/**
 * The host's screen model is the only answerer of terminal queries (spec 2026-12-09 typing path,
 * S-5a, AC-24).
 *
 * The expected bytes are what the app's own xterm, with its addons, sent for the same output on a
 * build with no silencer (`scripts/dev/capture-query-replies.mjs`). The real host core runs over a
 * port pair with a fake node-pty, so a reply is what reaches the process's stdin.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

interface FakeProc {
  pid: number
  written: string[]
  onData(cb: (data: string) => void): void
  onExit(cb: (evt: { exitCode: number }) => void): void
  write(data: string): void
  resize(): void
  kill(): void
  pause(): void
  resume(): void
  emit(data: string): void
}

const h = vi.hoisted(() => ({ spawned: [] as unknown[] }))

vi.mock('node-pty', () => ({
  spawn: () => {
    let data: (d: string) => void = () => {}
    const proc: FakeProc = {
      pid: 100 + h.spawned.length,
      written: [],
      onData: (cb) => void (data = cb),
      onExit: () => {},
      write: (d) => void proc.written.push(d),
      resize: () => {},
      kill: () => {},
      pause: () => {},
      resume: () => {},
      emit: (d) => data(d)
    }
    h.spawned.push(proc)
    return proc
  }
}))

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPtyHostClient } from '../src/main/pty-host/client'
import { createPtyHostCore } from '../src/main/pty-host/core'
import {
  createPortPair,
  versioned,
  type HostToMain,
  type MainToHost
} from '../src/main/pty-host/protocol'
import { createPtyHostSupervisor, type HostProcess } from '../src/main/pty-host/supervisor'
import { ScreenModel } from '../src/main/terminal-screen'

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

interface Fixture {
  recordedFrom: { commit: string }
  grid: { cols: number; rows: number }
  theme: { id: string; colors: Record<string, string> }
  cell: { width: number; height: number }
  cases: Case[]
}

const fixture: Fixture = JSON.parse(
  readFileSync(resolve(__dirname, 'fixtures/terminal-query-replies.json'), 'utf8')
)
const looks = { colors: fixture.theme.colors, cell: fixture.cell }

const outputOf = (c: Case): string =>
  c.output ?? readFileSync(resolve(__dirname, 'fixtures', c.file!), 'utf8')

const ESC = '\x1b'
/** The one stated limit: a model has no renderer to ask for its canvas size. */
const UNANSWERED = `${ESC}[?2;1;0S`

/** The parser works through its queue on timers. */
const parsed = (): Promise<void> => new Promise((done) => setTimeout(done, 10))

function host(theme: typeof looks | null = looks): {
  emit(data: string): Promise<string>
  post(message: object): void
  heard: HostToMain[]
  proc: FakeProc
} {
  const pair = createPortPair()
  createPtyHostCore(pair.host)
  const heard: HostToMain[] = []
  pair.main.onMessage((message) => heard.push(message))
  const post = (message: object): void => pair.main.postMessage(versioned(message as MainToHost))
  if (theme) post({ type: 'theme', looks: theme })
  post({
    type: 'spawn',
    id: 'p',
    incarnation: 1,
    file: 'sh',
    args: [],
    options: { cols: fixture.grid.cols, rows: fixture.grid.rows }
  })
  const proc = h.spawned[h.spawned.length - 1] as FakeProc
  return {
    post,
    heard,
    proc,
    /** Print `data` and return what the model wrote back to the process for it. */
    async emit(data) {
      const before = proc.written.length
      proc.emit(data)
      post({ type: 'flush', id: 'p', request: 1 })
      await parsed()
      return proc.written.slice(before).join('')
    }
  }
}

afterEach(() => {
  h.spawned.length = 0
})

describe('each query gets the recorded reply exactly once', () => {
  it('records from a commit, and leaves out only the pixel-geometry graphics query', () => {
    expect(fixture.recordedFrom.commit).toMatch(/^[0-9a-f]{40}$/)
    const out = fixture.cases.flatMap((c) => c.replies).filter((r) => r.query === UNANSWERED)
    expect(out).toHaveLength(1)
  })

  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', async (_name, recorded) => {
    const terminal = host()
    const output = outputOf(recorded)
    const got: Reply[] = []
    let from = 0
    for (const entry of recorded.replies) {
      const reply = await terminal.emit(output.slice(from, entry.end))
      got.push({ ...entry, reply })
      from = entry.end
    }
    expect(got).toEqual(
      recorded.replies.map((r) => (r.query === UNANSWERED ? { ...r, reply: '' } : r))
    )
    // Nothing after the last query is one.
    expect(await terminal.emit(output.slice(from))).toBe('')
  })

  it('answers a query split across two chunks once, wherever it is cut', async () => {
    for (const recorded of fixture.cases.filter((c) => c.file)) {
      const answered = recorded.replies.filter((r) => r.reply)
      for (const at of [1, -1]) {
        const terminal = host()
        const output = outputOf(recorded)
        let from = 0
        for (const entry of answered) {
          const start = entry.end - entry.query.length
          const cut = at > 0 ? start + at : entry.end + at
          await terminal.emit(output.slice(from, start))
          const first = await terminal.emit(output.slice(start, cut))
          const second = await terminal.emit(output.slice(cut, entry.end))
          expect([recorded.name, entry.query, first + second]).toEqual([
            recorded.name,
            entry.query,
            entry.reply
          ])
          from = entry.end
        }
      }
    }
  })

  it('holds the default colours before a theme, and no cell size', async () => {
    const terminal = host(null)
    expect(await terminal.emit(`${ESC}]10;?${ESC}\\`)).toBe(`${ESC}]10;rgb:ffff/ffff/ffff${ESC}\\`)
    expect(await terminal.emit(`${ESC}]11;?${ESC}\\`)).toBe(`${ESC}]11;rgb:0000/0000/0000${ESC}\\`)
    expect(await terminal.emit(`${ESC}]4;1;?${ESC}\\`)).toBe(
      `${ESC}]4;1;rgb:cccc/0000/0000${ESC}\\`
    )
    expect(await terminal.emit(`${ESC}[16t${ESC}[14t`)).toBe('')
  })

  it('reports a colour the program set until the theme changes', async () => {
    const terminal = host()
    const background = `${ESC}]11;?${ESC}\\`
    const themed = `${ESC}]11;rgb:1717/1212/0e0e${ESC}\\`
    const set = `${ESC}]11;rgb:1010/2020/3030${ESC}\\`
    await terminal.emit(`${ESC}]11;#102030${ESC}\\`)
    expect(await terminal.emit(background)).toBe(set)
    // The same theme sent again, as a new host or a font change does, is no change.
    terminal.post({ type: 'theme', looks })
    expect(await terminal.emit(background)).toBe(set)
    terminal.post({
      type: 'theme',
      looks: { colors: { ...looks.colors, background: '#fafafa' }, cell: looks.cell }
    })
    expect(await terminal.emit(background)).toBe(`${ESC}]11;rgb:fafa/fafa/fafa${ESC}\\`)
    terminal.post({ type: 'theme', looks })
    expect(await terminal.emit(background)).toBe(themed)
  })

  it('answers a terminal that was spawned before the theme arrived, from then on', async () => {
    const terminal = host(null)
    terminal.post({ type: 'theme', looks })
    expect(await terminal.emit(`${ESC}]11;?${ESC}\\${ESC}[16t`)).toBe(
      `${ESC}]11;rgb:1717/1212/0e0e${ESC}\\${ESC}[6;17;7t`
    )
  })

  it('writes a reply without opening a keystroke window', async () => {
    const terminal = host()
    await terminal.emit(`${ESC}[6n`)
    terminal.heard.length = 0
    terminal.proc.emit('x')
    // Inside a window the chunk would have left at once, marked fast.
    expect(terminal.heard.filter((m) => m.type === 'data')).toEqual([])
    await parsed()
    await parsed()
    expect(terminal.heard.filter((m) => m.type === 'data')).toMatchObject([{ fast: false }])
  })

  it('gives a new host the theme before the spawns queued for it', async () => {
    const forked: { ready(): void; exit(code: number): void }[] = []
    const supervisor = createPtyHostSupervisor({
      livePtys: () => client.livePtys(),
      hostGone: () => client.hostGone(),
      greeting: () => client.greeting()
    })
    const client = createPtyHostClient(supervisor.port)
    supervisor.start(() => {
      // The real core behind each fake host process: it hears only what that process is sent.
      const pair = createPortPair()
      createPtyHostCore(pair.host)
      let listener: (message: never) => void = () => {}
      let exited: (code: number) => void = () => {}
      pair.main.onMessage((message) => listener(message as never))
      const process: HostProcess = {
        postMessage: (message) => pair.main.postMessage(message),
        onMessage: (next) => void (listener = next as never),
        onExit: (next) => void (exited = next),
        kill: () => {}
      }
      forked.push({
        ready: () => listener(versioned({ type: 'ready' }) as never),
        exit: (code) => exited(code)
      })
      return process
    })
    client.setLooks(looks)
    forked[0]!.ready()
    forked[0]!.exit(139)
    // The host is coming up again: this spawn waits for its ready.
    const pty = client.spawn('sh', [], { ptyId: 'late', cols: 120, rows: 40 })
    pty.start()
    expect(h.spawned).toHaveLength(0)
    forked[1]!.ready()
    const proc = h.spawned[0] as FakeProc
    proc.emit(`${ESC}]11;?${ESC}\\`)
    await new Promise((done) => setTimeout(done, 60))
    expect(proc.written).toEqual([`${ESC}]11;rgb:1717/1212/0e0e${ESC}\\`])
    client.release('late')
    supervisor.stop()
  })

  it("gets no answer from main's agent-terminal models", async () => {
    const replies: string[] = []
    const model = new ScreenModel({
      cols: 80,
      rows: 24,
      onReply: (reply: string) => replies.push(reply),
      onBacklog: () => {}
    } as ConstructorParameters<typeof ScreenModel>[0])
    ;(model.write as (data: string, answer?: boolean) => void)(
      `${ESC}[c${ESC}[6n${ESC}]11;?${ESC}\\`,
      true
    )
    await model.barrier()
    expect(replies).toEqual([])
    model.dispose()
  })
})

describe('the models take turns', () => {
  // A key and its echo are read between turns of the event loop. Each model that parses on its own
  // timer adds to what the loop does first, so ten printing PTYs held the echo for ten parses.
  it('parses one printing model per turn of the loop, and answers them all', async () => {
    const pair = createPortPair()
    createPtyHostCore(pair.host)
    const post = (message: object): void => pair.main.postMessage(versioned(message as MainToHost))
    const count = 10
    for (let i = 0; i < count; i++) {
      post({
        type: 'spawn',
        id: `p${i}`,
        incarnation: 1,
        file: 'sh',
        args: [],
        options: { cols: 80, rows: 24 }
      })
    }
    const procs = h.spawned as FakeProc[]
    const answered = (): number => procs.filter((p) => p.written.length > 0).length

    // All print in one turn, as processes on the same tick do. The reply to the query says that
    // model has parsed its chunk.
    for (const proc of procs) proc.emit(`${'x'.repeat(2048)}${ESC}[5n`)
    for (let i = 0; i < count; i++) post({ type: 'flush', id: `p${i}`, request: i + 1 })

    const perTurn: number[] = []
    let seen = 0
    const deadline = performance.now() + 2_000
    while (seen < count && performance.now() < deadline) {
      await new Promise((done) => setImmediate(done))
      perTurn.push(answered() - seen)
      seen = answered()
    }

    expect(seen).toBe(count)
    expect(Math.max(...perTurn)).toBe(1)
    for (const proc of procs) expect(proc.written).toEqual([`${ESC}[0n`])
  })
})
