/**
 * The colours a screen model reports (spec 2026-12-09 typing path, S-5a): what a window's xterm
 * would hold after the same theme and the same program output. It mirrors xterm 6.0.0's theme
 * service: its default palette, the cursor blended over the background, and a theme change that
 * drops what the program set.
 */
import type { TerminalLooks } from './protocol'

export type Rgb = [number, number, number]

/** xterm's colour event indices past the palette. */
export const FOREGROUND = 256
export const BACKGROUND = 257
export const CURSOR = 258

/** A colour event of xterm's input handler (OSC 4, 10, 11, 12 and 104, 110, 111, 112). */
export interface ColorEvent {
  /** 0 report, 1 set, 2 restore. */
  type: number
  index?: number
  color?: Rgb
}

const REPORT = 0
const SET = 1
const RESTORE = 2

/** The order of a theme's first sixteen entries. */
const ANSI_NAMES = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite'
]

const DEFAULT_16 = [
  '#2e3436',
  '#cc0000',
  '#4e9a06',
  '#c4a000',
  '#3465a4',
  '#75507b',
  '#06989a',
  '#d3d7cf',
  '#555753',
  '#ef2929',
  '#8ae234',
  '#fce94f',
  '#729fcf',
  '#ad7fa8',
  '#34e2e2',
  '#eeeeec'
]

interface Rgba {
  rgb: Rgb
  alpha: number
}

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`; anything else is not read. */
function parse(css: string | undefined): Rgba | undefined {
  if (!css) return undefined
  const text = css.trim()
  const hex = /^#([\da-f]{3,8})$/i.exec(text)?.[1]
  if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex
    const at = (i: number): number => parseInt(full.slice(i, i + 2), 16)
    return { rgb: [at(0), at(2), at(4)], alpha: full.length === 8 ? at(6) / 255 : 1 }
  }
  const call = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(text)
  if (!call) return undefined
  return {
    rgb: [Number(call[1]), Number(call[2]), Number(call[3])],
    alpha: call[4] === undefined ? 1 : Number(call[4])
  }
}

const solid = (css: string): Rgb => parse(css)!.rgb

function defaultPalette(): Rgb[] {
  const palette = DEFAULT_16.map(solid)
  const levels = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff]
  for (let i = 0; i < 216; i++) {
    palette.push([levels[Math.floor(i / 36) % 6]!, levels[Math.floor(i / 6) % 6]!, levels[i % 6]!])
  }
  for (let i = 0; i < 24; i++) palette.push([8 + i * 10, 8 + i * 10, 8 + i * 10])
  return palette
}

/** Every colour a theme gives, by index: the 256 of the palette, then fore, back and cursor. */
function themed(looks: TerminalLooks | undefined): Rgb[] {
  const colors = looks?.colors ?? {}
  const table = defaultPalette()
  ANSI_NAMES.forEach((name, i) => {
    const given = parse(colors[name])
    if (given) table[i] = given.rgb
  })
  const foreground = parse(colors.foreground)?.rgb ?? solid('#ffffff')
  const background = parse(colors.background)?.rgb ?? solid('#000000')
  const cursor = parse(colors.cursor) ?? { rgb: solid('#ffffff'), alpha: 1 }
  table[FOREGROUND] = foreground
  table[BACKGROUND] = background
  table[CURSOR] = background.map((under, i) =>
    Math.round(under + (cursor.rgb[i]! - under) * cursor.alpha)
  ) as Rgb
  return table
}

const hex2 = (n: number): string => n.toString(16).padStart(2, '0')
const wide = (rgb: Rgb): string => `rgb:${rgb.map((n) => hex2(n) + hex2(n)).join('/')}`
const same = (a: Rgb, b: Rgb): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]

/** The OSC identifier of a colour index. */
const ident = (index: number): string =>
  index === FOREGROUND ? '10' : index === BACKGROUND ? '11' : index === CURSOR ? '12' : `4;${index}`

export interface ScreenColors {
  /** A new theme. One that changes a colour drops what the program set; the same one does not. */
  theme(looks: TerminalLooks): void
  /** Apply xterm's events and return the replies of the reports among them. */
  apply(events: readonly ColorEvent[]): string
  /** The sequences that set what the program changed, for a snapshot. */
  changed(): string
}

export function createScreenColors(looks: TerminalLooks | undefined): ScreenColors {
  let base = themed(looks)
  let now = [...base]
  const touched = new Set<number>()
  const restore = (index: number): void => {
    now[index] = base[index]!
    touched.delete(index)
  }
  return {
    theme(next) {
      const table = themed(next)
      if (table.every((rgb, i) => same(rgb, base[i]!))) return
      base = table
      now = [...table]
      touched.clear()
    },
    apply(events) {
      let replies = ''
      for (const event of events) {
        const index = event.index
        if (event.type === RESTORE) {
          // No index: the whole palette.
          if (index === undefined) for (let i = 0; i < 256; i++) restore(i)
          else if (now[index]) restore(index)
        } else if (index !== undefined && now[index]) {
          if (event.type === SET && event.color) {
            now[index] = event.color
            touched.add(index)
          } else if (event.type === REPORT) {
            replies += `\x1b]${ident(index)};${wide(now[index]!)}\x1b\\`
          }
        }
      }
      return replies
    },
    changed() {
      return [...touched]
        .filter((i) => !same(now[i]!, base[i]!))
        .map((i) => `\x1b]${ident(i)};${wide(now[i]!)}\x1b\\`)
        .join('')
    }
  }
}
