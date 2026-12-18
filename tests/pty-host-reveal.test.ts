/**
 * The host's reveal answer (spec 2026-12-09 typing path, S-5a, AC-27): a terminal that receives it,
 * and then the output after it, matches one that received everything.
 *
 * The real host core over a port pair with a fake node-pty. The window that asks is S-5b's; here
 * the test posts `reveal` itself and plays the consumer on a headless xterm.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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
  type HostDataPort,
  type HostToMain,
  type HostToWindow,
  type MainToHost
} from '../src/main/pty-host/protocol'
import { output as inlineViewport, scroll as inlineScroll } from './fixtures/inline-viewport.mjs'
import { output as padOutput } from './fixtures/pad-output.mjs'
import { output as staticTui, scroll as tuiScroll } from './fixtures/static-tui.mjs'
import { consumer as consumerOf, history, shown, type Consumer } from './helpers/screen-consumer'

const ESC = '\x1b'
const KIB = 1024
const MIB = 1024 * 1024
const COLS = 120
const ROWS = 40

type Revealed = Extract<HostToMain, { type: 'revealed' }>

const consumer = (cols = COLS, rows = ROWS): Consumer => consumerOf(cols, rows)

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
async function reveals(
  story: Story,
  expected: 'suffix' | 'snapshot',
  h: ReturnType<typeof host> & { hide?(): void } = host()
): Promise<Revealed> {
  h.emit(story.had)
  const fromSeq = h.flushed()
  h.hide?.()
  h.emit(story.missed)
  // A hidden PTY sends the window nothing of what it missed.
  if (h.hide) expect(h.flushed() === fromSeq ? h.after(fromSeq) : 'sent while hidden').toBe('')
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

/** One story per input, cut point and kind of answer. */
function cutStories(reach: () => Parameters<typeof reveals>[2]): void {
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
              expected,
              reach()
            )
          })
        }
      }
    })
  }
}

describe('a revealed terminal matches a continuous one', () => {
  cutStories(() => undefined)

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

  it('a snapshot restores the keypad mode and the pixel mouse encoding', async () => {
    const h = host()
    h.emit(`${ESC}=${ESC}[?1003h${ESC}[?1016hkeypad and pixels`)
    h.flushed()
    // A resize after the offset asked for makes the answer a snapshot.
    h.resize(COLS, ROWS + 1)
    const answer = await h.reveal(0)
    expect(answer.kind).toBe('snapshot')
    const revealed = consumer(answer.cols, answer.rows)
    await revealed.write(answer.data)
    expect(revealed.term.modes.applicationKeypadMode).toBe(true)
    expect(shown(revealed)).toMatchObject({ encoding: 'SGR_PIXELS' })
    expect(revealed.term.modes.mouseTrackingMode).toBe('any')
  })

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

type WindowRevealed = Extract<HostToWindow, { type: 'revealed' }>

/** A host with one PTY and a window on the data port, which says what S-5b's preload says. */
function windowed() {
  const pair = createPortPair()
  createPtyHostCore(pair.host)
  pair.main.onMessage(() => {})
  const got: HostToWindow[] = []
  let send: (message: unknown) => void = () => {}
  const port: HostDataPort = {
    postMessage: (message) => void got.push(message as HostToWindow),
    onMessage: (listener) => void (send = listener),
    close: () => {}
  }
  const post = (message: MainToHost): void => {
    pair.main.postMessage(versioned(message))
  }
  const options = { cols: COLS, rows: ROWS }
  post({ type: 'spawn', id: 'p', incarnation: 1, file: 'sh', args: [], options })
  const proc = h.spawned[h.spawned.length - 1] as FakeProc
  post({ type: 'document', doc: 'one' })
  pair.main.postMessage(versioned({ type: 'connectWindow', link: 1 }), [port])
  send(versioned({ type: 'hello', link: 1 }))
  post({ type: 'cutover', link: 1, paused: [] })
  let rev = 0
  let request = 0
  const chunks = (): { data: string; seq: number }[] =>
    got.flatMap((message) => (message.type === 'data' ? [message] : []))
  return {
    emit: (data: string): void => proc.emit(data),
    resize: (cols: number, rows: number): void =>
      post({ type: 'resize', id: 'p', incarnation: 1, cols, rows }),
    flush: (): void => post({ type: 'flush', id: 'p', request: ++request }),
    hide: (doc = 'one'): void =>
      send(versioned({ type: 'setDelivery', doc, rev: ++rev, hidden: ['p'] })),
    /** Everything the window was sent, and what of it ends above `seq`. */
    text: (seq = 0): string =>
      chunks()
        .filter((chunk) => chunk.seq > seq)
        .map((chunk) => chunk.data)
        .join(''),
    upTo: (seq: number): string =>
      chunks()
        .filter((chunk) => chunk.seq <= seq)
        .map((chunk) => chunk.data)
        .join(''),
    /** Asks on the port; `undefined` when nothing answers within a few turns. */
    async reveal(
      fromSeq: number | 'none' | 'live',
      over: { doc?: string; rev?: number; wait?: number } = {}
    ): Promise<WindowRevealed | undefined> {
      const id = ++request
      send(
        versioned({
          type: 'reveal',
          id: 'p',
          request: id,
          fromSeq,
          doc: over.doc ?? 'one',
          rev: over.rev ?? ++rev
        })
      )
      for (let i = 0; i < (over.wait ?? 100); i++) {
        const answer = got.find(
          (message): message is WindowRevealed =>
            message.type === 'revealed' && message.request === id
        )
        if (answer) return answer
        await new Promise((done) => setTimeout(done, 1))
      }
      return undefined
    }
  }
}

describe('the window asks on its own route', () => {
  const seen = 'seen\r\n'
  const missed = 'missed one\r\n'
  const pending = 'in flight\r\n'
  const after = 'after\r\n'

  it('reveal answers a suffix or a snapshot without gap or duplicate', async () => {
    for (const kind of ['suffix', 'snapshot'] as const) {
      const w = windowed()
      w.emit(seen)
      w.flush()
      w.hide()
      w.emit(missed)
      w.flush()
      // Still in the flusher when the reveal arrives: it belongs to the answer.
      w.emit(pending)
      expect(w.text()).toBe(seen)
      // A resize after the offset asked for makes the answer a snapshot.
      if (kind === 'snapshot') w.resize(COLS, ROWS + 1)

      const answer = (await w.reveal(bytes(seen)))!
      expect(answer.kind).toBe(kind)
      expect(answer.endSeq).toBe(bytes(seen + missed + pending))
      w.emit(after)
      w.flush()

      // Nothing the answer covers was sent as a chunk, and everything after it was.
      expect(w.upTo(answer.endSeq)).toBe(seen)
      expect(w.text(answer.endSeq)).toBe(after)
      if (kind === 'suffix') {
        expect(seen + answer.data + w.text(answer.endSeq)).toBe(seen + missed + pending + after)
      } else {
        const continuous = consumer()
        await continuous.write(seen + missed + pending)
        continuous.term.resize(COLS, ROWS + 1)
        await continuous.write(after)
        const revealed = consumer(answer.cols, answer.rows)
        await revealed.write(answer.data + w.text(answer.endSeq))
        expect(shown(revealed)).toEqual(shown(continuous))
        expect(history(revealed)).toEqual(history(continuous))
      }
    }
  })

  it('ignores a reveal of another document and one older than the set', async () => {
    const w = windowed()
    w.hide()
    expect(await w.reveal('none', { doc: 'zero' })).toBeUndefined()
    expect(await w.reveal('none', { rev: 0 })).toBeUndefined()
    w.emit(missed)
    w.flush()
    expect(w.text()).toBe('')
  })

  it('answers an observer with no data and turns delivery on', async () => {
    const w = windowed()
    w.hide()
    w.emit(missed)
    w.flush()
    const answer = await w.reveal('live')
    expect(answer).toMatchObject({ kind: 'suffix', data: '', endSeq: bytes(missed) })
    w.emit(after)
    w.flush()
    expect(w.text()).toBe(after)
  })
})

/** The window route behind the shape of `host()`, hidden once the consumer has what it had. */
function hiddenWindow(): ReturnType<typeof host> & { hide(): void } {
  const w = windowed()
  return {
    hide: () => w.hide(),
    emit(data) {
      // As a PTY hands it over: in pieces, never splitting a surrogate pair.
      for (let i = 0; i < data.length;) {
        let end = Math.min(data.length, i + 4 * KIB)
        if (end < data.length && /[\ud800-\udbff]/.test(data[end - 1]!)) end--
        w.emit(data.slice(i, end))
        i = end
      }
    },
    resize: w.resize,
    flushed() {
      w.flush()
      return bytes(w.text())
    },
    reveal: async (fromSeq) => (await w.reveal(fromSeq, { wait: 30_000 })) as unknown as Revealed,
    after: (seq) => w.text(seq)
  }
}

describe('a revealed terminal matches a continuous one, through a hidden reveal', () => {
  cutStories(hiddenWindow)
})
