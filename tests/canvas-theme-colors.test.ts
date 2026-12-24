import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Canvas map S-2 — the blue and purple of every theme, as the spec sets them. The soft fill is the
 * same colour at 18%, and at 12% in a light theme.
 */

const COLOURS: Record<string, { blue: string; purple: string; soft: number }> = {
  default: { blue: '#6f9fd0', purple: '#a98bc9', soft: 0.18 },
  light: { blue: '#2563eb', purple: '#9333ea', soft: 0.12 },
  'tokyo-night': { blue: '#7dcfff', purple: '#bb9af7', soft: 0.18 },
  dracula: { blue: '#8be9fd', purple: '#bd93f9', soft: 0.18 },
  'catppuccin-mocha': { blue: '#89b4fa', purple: '#cba6f7', soft: 0.18 },
  'catppuccin-latte': { blue: '#1a5de0', purple: '#8839ef', soft: 0.12 },
  'one-dark': { blue: '#61afef', purple: '#c678dd', soft: 0.18 },
  'github-dark': { blue: '#79c0ff', purple: '#bc8cff', soft: 0.18 },
  'github-light': { blue: '#0a53a8', purple: '#8250df', soft: 0.12 },
  'gruvbox-dark': { blue: '#83a598', purple: '#d3869b', soft: 0.18 },
  'gruvbox-light': { blue: '#076678', purple: '#8f3f71', soft: 0.12 },
  nord: { blue: '#81a1c1', purple: '#bd9ab7', soft: 0.18 },
  monospace: { blue: '#8f9fb8', purple: '#a99ab8', soft: 0.18 }
}

const css = readFileSync(resolve(__dirname, '../src/renderer/src/styles/themes.css'), 'utf8')
const VARIANT = /^:root\[data-theme='([\w-]+)'\]\s*\{/gm

/** The declarations of each theme: everything before the first variant is the default. */
function blocks(): Map<string, string> {
  const starts = [...css.matchAll(VARIANT)].map((m) => ({ name: m[1], at: m.index }))
  const out = new Map([['default', css.slice(0, starts[0].at)]])
  starts.forEach((s, i) => out.set(s.name, css.slice(s.at, starts[i + 1]?.at)))
  return out
}

const value = (block: string, token: string): string | undefined =>
  new RegExp(`${token}:\\s*([^;]+);`).exec(block)?.[1].trim()

const soft = (hex: string, alpha: number): string => {
  const channel = (i: number): number => parseInt(hex.slice(i, i + 2), 16)
  return `rgba(${channel(1)}, ${channel(3)}, ${channel(5)}, ${alpha})`
}

describe('canvas tones in the themes', () => {
  it('names the 13 themes and no other', () => {
    expect([...blocks().keys()].sort()).toEqual(Object.keys(COLOURS).sort())
  })

  it.each(Object.entries(COLOURS))('%s has its blue and purple', (name, colours) => {
    const block = blocks().get(name)!
    expect(value(block, '--color-blue')).toBe(colours.blue)
    expect(value(block, '--color-purple')).toBe(colours.purple)
    expect(value(block, '--color-blue-soft')).toBe(soft(colours.blue, colours.soft))
    expect(value(block, '--color-purple-soft')).toBe(soft(colours.purple, colours.soft))
  })
})
