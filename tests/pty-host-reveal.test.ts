/**
 * The host's reveal answer (spec 2026-12-09 typing path, S-5a, AC-27): a terminal that receives it,
 * and then the output after it, matches one that received everything.
 *
 * The real host core over a port pair with a fake node-pty. The window that asks is S-5b's; here
 * the test posts `reveal` itself and plays the consumer on a headless xterm.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'

interface FakeProc {
  onData(cb: (data: string) => void): void
  onExit(): void
  write(): void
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
      onData: (cb) => void (data = cb),
      onExit: () => {},
      write: () => {},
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

import { createPtyHostCore } from '../src/main/pty-host/core'
import {
  createPortPair,
  versioned,
  type HostToMain,
  type MainToHost
} from '../src/main/pty-host/protocol'
import { output as inlineViewport, scroll as inlineScroll } from './fixtures/inline-viewport.mjs'
import { output as padOutput } from './fixtures/pad-output.mjs'
import { output as staticTui, scroll as tuiScroll } from './fixtures/static-tui.mjs'

const ESC = '\x1b'
const KIB = 1024
const MIB = 1024 * 1024
const COLS = 120
const ROWS = 40

type Revealed = Extract<HostToMain, { type: 'revealed' }>

afterEach(() => {
  h.spawned.length = 0
})

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8')

/** A host with one PTY, and what a window would hear from it. */
function host(): {
  emit(data: string): void
  resize(cols: number, rows: number): void
  /** Everything printed so far goes out, and the offset it ends at. */
  flushed(): number
  reveal(fromSeq: number | 'none'): Promise<Revealed>
  /** The chunks sent after offset `seq`. */
  after(seq: number): string
} {
  const pair = createPortPair()
  createPtyHostCore(pair.host)
  const chunks: { data: string; seq: number }[] = []
  let answered: (revealed: Revealed) => void = () => {}
  pair.main.onMessage((message) => {
    if (message.type === 'data') chunks.push({ data: message.data, seq: message.seq })
    if (message.type === 'revealed') answered(message)
  })
  const post = (message: MainToHost): void => {
    pair.main.postMessage(versioned(message))
  }
  post({
    type: 'spawn',
    id: 'p',
    incarnation: 1,
    file: 'sh',
    args: [],
    options: { cols: COLS, rows: ROWS }
  })
  const proc = h.spawned[h.spawned.length - 1] as FakeProc
  let request = 0
  return {
    emit(data) {
      // As a PTY hands it over: in pieces, never splitting a surrogate pair.
      for (let i = 0; i < data.length;) {
        let end = Math.min(data.length, i + 4 * KIB)
        if (end < data.length && /[\ud800-\udbff]/.test(data[end - 1]!)) end--
        proc.emit(data.slice(i, end))
        i = end
      }
    },
    resize(cols, rows) {
      post({ type: 'resize', id: 'p', incarnation: 1, cols, rows })
    },
    flushed() {
      post({ type: 'flush', id: 'p', request: ++request })
      return chunks.length ? chunks[chunks.length - 1]!.seq : 0
    },
    reveal(fromSeq) {
      return new Promise((done) => {
        answered = done
        post({ type: 'reveal', id: 'p', request: ++request, fromSeq })
      })
    },
    after: (seq) =>
      chunks
        .filter((c) => c.seq > seq)
        .map((c) => c.data)
        .join('')
  }
}

interface Consumer {
  term: Terminal
  write(data: string): Promise<void>
  /** The colours the program set, by index. */
  colours: Map<number, string>
}

function consumer(cols = COLS, rows = ROWS): Consumer {
  const term = new Terminal({ cols, rows, scrollback: 10_000, allowProposedApi: true })
  const colours = new Map<number, string>()
  const core = (
    term as unknown as {
      _core: {
        _inputHandler: {
          onColor(l: (e: { type: number; index?: number; color?: number[] }[]) => void): void
        }
      }
    }
  )._core
  core._inputHandler.onColor((events) => {
    for (const event of events) {
      if (event.type === 1) colours.set(event.index!, event.color!.join(','))
      else if (event.type === 2) colours.delete(event.index!)
    }
  })
  return { term, colours, write: (data) => new Promise((done) => term.write(data, done)) }
}

interface Internals {
  coreService: { isCursorHidden: boolean }
  coreMouseService: { activeEncoding: string }
  _bufferService: { buffer: { scrollTop: number; scrollBottom: number } }
}

/** A line with what every cell shows: its character and its colours and styles. */
function line(term: Terminal, y: number): string {
  const row = term.buffer.active.getLine(y)
  if (!row) return ''
  let out = ''
  for (let x = 0; x < term.cols; x++) {
    const c = row.getCell(x)!
    if (c.getWidth() === 0) continue
    const style = [
      c.isBold(),
      c.isDim(),
      c.isItalic(),
      c.isUnderline(),
      c.isInverse(),
      c.getFgColorMode(),
      c.getFgColor(),
      c.getBgColorMode(),
      c.getBgColor()
    ]
    const plain = style.every((v) => !v)
    const chars = c.getChars() || ' '
    out += plain ? chars : `${chars}{${style.map(Number).join('.')}}`
  }
  // A blank cell and one never written look the same.
  return out.replace(/ +$/, '')
}

/** What AC-27 compares: the screen, the cursor, the region and the modes. */
function shown(c: Consumer): object {
  const { term } = c
  const core = (term as unknown as { _core: Internals })._core
  const buffer = term.buffer.active
  return {
    grid: [term.cols, term.rows],
    buffer: buffer.type,
    rows: Array.from({ length: term.rows }, (_, y) => line(term, buffer.baseY + y)),
    cursor: [buffer.cursorX, buffer.cursorY, core.coreService.isCursorHidden],
    region: [core._bufferService.buffer.scrollTop, core._bufferService.buffer.scrollBottom],
    modes: term.modes,
    encoding: core.coreMouseService.activeEncoding,
    colours: [...c.colours]
  }
}

/** Every line, scrollback included. */
const history = (c: Consumer): string[] =>
  Array.from({ length: c.term.buffer.normal.length }, (_, y) => {
    const row = c.term.buffer.normal.getLine(y)!
    return row.translateToString(true)
  })

interface Story {
  /** What the consumer had when it stopped receiving. */
  had: string
  /** What was printed while it received nothing, up to the reveal. */
  missed: string
  /** What is printed after the reveal. */
  later: string
  /** Output that scrolls, to try the region again afterwards. */
  further: string
}

/** Run a story and check the revealed terminal against one that received everything. */
async function reveals(story: Story, expected: 'suffix' | 'snapshot'): Promise<Revealed> {
  const h = host()
  h.emit(story.had)
  const fromSeq = h.flushed()
  h.emit(story.missed)
  const answer = await h.reveal(fromSeq)
  expect(answer.kind).toBe(expected)
  expect(answer.endSeq).toBe(bytes(story.had) + bytes(story.missed))
  h.emit(story.later)
  h.flushed()

  const continuous = consumer()
  await continuous.write(story.had + story.missed + story.later)

  let revealed: Consumer
  if (answer.kind === 'suffix') {
    revealed = consumer()
    await revealed.write(story.had)
  } else {
    revealed = consumer(answer.cols, answer.rows)
  }
  await revealed.write(answer.data)
  await revealed.write(h.after(answer.endSeq))

  expect(shown(revealed)).toEqual(shown(continuous))
  expect(history(revealed)).toEqual(history(continuous))
  await continuous.write(story.further)
  await revealed.write(story.further)
  expect(shown(revealed)).toEqual(shown(continuous))
  return answer
}

const colourSet = `${ESC}]11;#102030${ESC}\\${ESC}]4;3;#445566\x07`
/** Printed up to the middle of each, the reveal lands inside it. */
const cuts = {
  'inside an OSC string': [`${ESC}]0;half a ti`, `tle\x07`],
  'inside a CSI holding a line feed': [`${ESC}[1\n`, `2;7Hafter the cut`]
} as const

const startup = (cli: string): string =>
  readFileSync(resolve(__dirname, 'fixtures/cli-startup', `${cli}.txt`), 'utf8')

const inputs = {
  'static-tui': {
    // Long enough that its own repaints pass the reveal buffer.
    output: () => staticTui({ frames: 20_000 }),
    further: tuiScroll()
  },
  'inline-viewport': {
    output: () => inlineViewport({ turns: 4_500 }),
    further: inlineScroll()
  },
  claude: { output: () => startup('claude') + padOutput(), further: '\r\nmore\r\n' },
  codex: { output: () => startup('codex') + padOutput(), further: '\r\nmore\r\n' },
  agy: { output: () => startup('agy') + padOutput(), further: '\r\nmore\r\n' }
}

describe('a revealed terminal matches a continuous one', () => {
  for (const [name, input] of Object.entries(inputs)) {
    describe(name, () => {
      for (const [where, [head, tail]] of Object.entries(cuts)) {
        for (const expected of ['suffix', 'snapshot'] as const) {
          it(`${where}, ${expected}`, { timeout: 60_000 }, async () => {
            const stream = colourSet + input.output()
            expect(bytes(stream)).toBeGreaterThan(MIB + 64 * KIB)
            // Partway: inside the reveal buffer, or further back than it holds.
            const back = expected === 'suffix' ? 200 * KIB : bytes(stream) - 4 * KIB
            let cut = stream.length - 1
            while (bytes(stream.slice(cut)) < back) cut -= Math.max(1, (back >> 4) | 0)
            cut = Math.max(cut, colourSet.length + 200)
            if (/[\udc00-\udfff]/.test(stream[cut]!)) cut--
            await reveals(
              {
                had: stream.slice(0, cut),
                missed: stream.slice(cut) + head,
                later: tail,
                further: input.further
              },
              expected
            )
          })
        }
      }
    })
  }

  it.each(Object.entries(inputs))(
    'resized with no output after it: %s',
    { timeout: 60_000 },
    async (_name, input) => {
      const stream = colourSet + input.output()
      const h = host()
      h.emit(stream)
      const fromSeq = h.flushed()
      h.resize(100, 30)
      const answer = await h.reveal(fromSeq)
      expect([answer.kind, answer.cols, answer.rows]).toEqual(['snapshot', 100, 30])
      const continuous = consumer()
      await continuous.write(stream)
      continuous.term.resize(100, 30)
      const revealed = consumer(answer.cols, answer.rows)
      await revealed.write(answer.data)
      expect(shown(revealed)).toEqual(shown(continuous))
      expect(history(revealed)).toEqual(history(continuous))
      await continuous.write(input.further)
      await revealed.write(input.further)
      expect(shown(revealed)).toEqual(shown(continuous))
    }
  )

  it('answers a new terminal with everything, while it is all still held', async () => {
    const h = host()
    h.emit('hello\r\nworld')
    const answer = await h.reveal('none')
    expect(answer).toMatchObject({ kind: 'suffix', data: 'hello\r\nworld', cols: COLS, rows: ROWS })
  })

  it('says so when it holds no screen for the PTY', async () => {
    const pair = createPortPair()
    createPtyHostCore(pair.host)
    const heard: HostToMain[] = []
    pair.main.onMessage((message) => heard.push(message))
    pair.main.postMessage(versioned({ type: 'reveal', id: 'no', request: 7, fromSeq: 'none' }))
    expect(heard).toMatchObject([{ type: 'revealed', id: 'no', request: 7, kind: 'gone' }])
  })

  it.each([
    ['a wrap the cursor waits on', `${'w'.repeat(COLS)}`, 'X'],
    ['the saved cursor of the program', `ab\r\ncd${ESC}7\r\n\r\nef`, `${ESC}8Z`],
    [
      'the alternate screen over a normal one',
      `normal text\r\nmore${ESC}[?1049h${ESC}[2J${ESC}[5;5Halt`,
      `${ESC}[?1049lZ`
    ],
    ['origin mode inside a region', `${ESC}[5;20r${ESC}[?6h${ESC}[3;4Hhere`, `${ESC}[1;1Htop`],
    ['an escape with an intermediate cut in two', `text${ESC}(`, `0qqq${ESC}(Bq`]
  ])('keeps %s through a snapshot', async (_name, before, after) => {
    const h = host()
    h.emit(before)
    h.flushed()
    h.resize(COLS, ROWS + 1)
    h.resize(COLS, ROWS)
    const answer = await h.reveal(0)
    expect(answer.kind).toBe('snapshot')
    const continuous = consumer()
    await continuous.write(before)
    continuous.term.resize(COLS, ROWS + 1)
    continuous.term.resize(COLS, ROWS)
    const revealed = consumer(answer.cols, answer.rows)
    await revealed.write(answer.data)
    expect(shown(revealed)).toEqual(shown(continuous))
    await continuous.write(after)
    await revealed.write(after)
    expect(shown(revealed)).toEqual(shown(continuous))
  })

  it.each([
    ['OSC', `${ESC}]0;`, '\x07'],
    ['DCS', `${ESC}P1$t`, `${ESC}\\`],
    ['APC', `${ESC}_`, `${ESC}\\`]
  ])(
    'prints nothing of a %s string longer than the buffer',
    { timeout: 30_000 },
    async (_kind, open, close) => {
      const payload = 'PAYLOAD '.repeat((1.5 * MIB) / 8)
      const before = `${ESC}[2Jscreen kept\r\nsecond`
      const h = host()
      h.emit(before)
      const fromSeq = h.flushed()
      h.emit(open + payload)
      const answer = await h.reveal(fromSeq)
      expect(answer.kind).toBe('snapshot')
      expect(answer.data).not.toContain('PAYLOAD')
      const later = `tail of the PAYLOAD${close}\r\nafter`
      h.emit(later)
      h.flushed()
      const continuous = consumer()
      await continuous.write(before + open + payload + later)
      const revealed = consumer()
      await revealed.write(answer.data)
      await revealed.write(h.after(answer.endSeq))
      expect(shown(revealed)).toEqual(shown(continuous))
      expect(history(revealed).join('\n')).not.toContain('PAYLOAD')
    }
  )
})
