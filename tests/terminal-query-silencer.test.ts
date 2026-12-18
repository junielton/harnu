/* eslint-disable no-control-regex -- the assertions match terminal reply sequences */
// @vitest-environment jsdom
/**
 * No consumer xterm answers a terminal query (spec 2026-12-09 typing path, S-5a, AC-24).
 *
 * The real `@xterm/xterm` with the image addon, built as a pane builds it. The recorded fixture
 * says which sequences made this terminal answer before there was a silencer.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ImageAddon } from '@xterm/addon-image'
import { Terminal } from '@xterm/xterm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { BACKGROUND, createScreenColors } from '../src/main/pty-host/screen-colors'
import { silenceTerminalQueries } from '../src/renderer/src/lib/terminal-query-silencer'
import { publishTerminalLooks } from '../src/renderer/src/lib/terminalTheme'

interface Fixture {
  cases: { name: string; file?: string; output?: string; replies: { reply: string }[] }[]
}

const fixture: Fixture = JSON.parse(
  readFileSync(resolve(__dirname, 'fixtures/terminal-query-replies.json'), 'utf8')
)

const ESC = '\x1b'

beforeAll(() => {
  window.matchMedia ??= (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false
    }) as MediaQueryList
})

/** Focus reports are input, not replies: a program that asks for them (?1004h) gets them. */
const FOCUS_REPORT = /^\x1b\[[IO]$/

const open: Terminal[] = []

function consumer(silenced: boolean): {
  term: Terminal
  sent: string[]
  write(data: string): Promise<void>
} {
  const term = new Terminal({ cols: 120, rows: 40, cursorBlink: true, allowProposedApi: true })
  term.loadAddon(new ImageAddon())
  if (silenced) silenceTerminalQueries(term)
  const host = document.createElement('div')
  document.body.appendChild(host)
  term.open(host)
  open.push(term)
  const sent: string[] = []
  term.onData((data) => sent.push(data))
  return { term, sent, write: (data) => new Promise((done) => term.write(data, done)) }
}

afterAll(() => {
  for (const term of open) term.dispose()
})

/** The palette the image addon keeps for sixel, as a program's SM/RM-less report sequences set it. */
const paletteLimit = async (terminal: ReturnType<typeof consumer>): Promise<number> => {
  const addon = (
    terminal.term as unknown as { _addonManager: { _addons: { instance: unknown }[] } }
  )._addonManager._addons[0]!.instance as { _opts: { sixelPaletteLimit: number } }
  return addon._opts.sixelPaletteLimit
}

describe('a consumer xterm answers no report form and keeps its effect', () => {
  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', async (_name, recorded) => {
    const output =
      recorded.output ?? readFileSync(resolve(__dirname, 'fixtures', recorded.file!), 'utf8')
    const before = consumer(false)
    await before.write(output)
    // Without the silencer this terminal answers, so silence below is the silencer's.
    if (recorded.replies.some((r) => r.reply)) expect(before.sent.join('')).not.toBe('')

    const silenced = consumer(true)
    await silenced.write(output)
    expect(silenced.sent.filter((data) => !FOCUS_REPORT.test(data))).toEqual([])
  })

  it('answers none of the report forms one by one', async () => {
    const terminal = consumer(true)
    await terminal.write(
      [
        `${ESC}[c`,
        `${ESC}[>c`,
        `${ESC}[5n`,
        `${ESC}[6n`,
        `${ESC}[?6n`,
        `${ESC}[?2004$p`,
        `${ESC}[4$p`,
        `${ESC}[14t`,
        `${ESC}[16t`,
        `${ESC}[18t`,
        `${ESC}P$qm${ESC}\\`,
        `${ESC}[?1;1S`,
        `${ESC}]10;?;?;?${ESC}\\`,
        `${ESC}]4;3;?\x07`
      ].join('')
    )
    expect(terminal.sent).toEqual([])
  })

  it('still applies a set that shares a sequence with a report', async () => {
    const plain = consumer(false)
    const silenced = consumer(true)
    const output = `${ESC}]10;#102030;?${ESC}\\${ESC}]4;2;#445566;3;?${ESC}\\`
    await plain.write(output)
    await silenced.write(output)
    expect(plain.sent).toHaveLength(2)
    expect(silenced.sent).toEqual([])
    const colours = (t: typeof plain): unknown =>
      (t.term as unknown as { _core: { _themeService: { colors: { foreground: object } } } })._core
        ._themeService.colors.foreground
    expect(colours(silenced)).toEqual(colours(plain))
  })

  it('still changes the sixel palette through a graphics report sequence', async () => {
    const terminal = consumer(true)
    expect(await paletteLimit(terminal)).toBe(256)
    await terminal.write(`${ESC}[?1;3;64S`)
    expect(await paletteLimit(terminal)).toBe(64)
    await terminal.write(`${ESC}[?1;2S`)
    expect(await paletteLimit(terminal)).toBe(256)
    expect(terminal.sent).toEqual([])
  })

  it('still sends what the user types, pastes, focuses and clicks', async () => {
    const terminal = consumer(true)
    await terminal.write(`${ESC}[?1004h${ESC}[?1000h${ESC}[?1006h`)
    // Asking for focus reports sends the present state at once.
    expect(terminal.sent).toEqual([`${ESC}[O`])
    terminal.sent.length = 0
    terminal.term.input('ls\r')
    terminal.term.paste('pasted')
    terminal.term.textarea!.focus()
    terminal.term.textarea!.blur()
    // A cursor-position report typed by the user looks like a reply and is still input.
    terminal.term.input(`${ESC}[1;5R`)
    expect(terminal.sent).toEqual(['ls\r', 'pasted', `${ESC}[I`, `${ESC}[O`, `${ESC}[1;5R`])
  })
})

/** jsdom draws nothing: a canvas that knows the colour formats an extension theme may use. */
function fakeCanvas(known: Record<string, [number, number, number, number]>): void {
  let fill: unknown = '#000000'
  const context = {
    createLinearGradient: () => ({}),
    set fillStyle(value: unknown) {
      // A canvas ignores a colour it cannot read, and keeps what it had.
      if (typeof value !== 'string' || value in known || value.startsWith('#')) fill = value
    },
    get fillStyle(): unknown {
      return fill
    },
    fillRect: () => {},
    getImageData: () => ({ data: known[fill as string] })
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
}

describe('the colours a window publishes are ones the host can read', () => {
  it('reports an extension theme written in another CSS format as the window draws it', () => {
    fakeCanvas({
      'hsl(0 0% 98%)': [250, 250, 250, 255],
      rebeccapurple: [102, 51, 153, 255],
      'hsl(0 0% 0% / 50%)': [0, 0, 0, 128]
    })
    const style = document.documentElement.style
    style.setProperty('--color-bg', 'hsl(0 0% 98%)')
    style.setProperty('--color-text', 'rebeccapurple')
    style.setProperty('--color-accent', '#102030')
    // Translucent or unreadable: xterm keeps its default for these, so the host must too.
    style.setProperty('--term-ansi-red', 'hsl(0 0% 0% / 50%)')
    style.setProperty('--term-ansi-green', 'not-a-colour')
    const ptyTheme = vi.fn()
    Object.assign(window, { api: { ptyTheme } })

    publishTerminalLooks()

    const looks = ptyTheme.mock.calls[0]![0]
    expect(looks.colors).toMatchObject({
      background: '#fafafa',
      foreground: '#663399',
      cursor: '#102030',
      red: 'hsl(0 0% 0% / 50%)',
      green: 'not-a-colour'
    })
    expect(createScreenColors(looks).apply([{ type: 0, index: BACKGROUND }])).toBe(
      `${ESC}]11;rgb:fafa/fafa/fafa${ESC}\\`
    )
    vi.restoreAllMocks()
  })
})
