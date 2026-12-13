import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TAG_PALETTE } from '../src/renderer/src/lib/tag-colours'

// The palette is repeated as CSS variables, in themes.css and in design.md §9
// (docs/lessons/code-patterns/006). Each file lists the dark set, then the light one.
function tokens(file: string): string[][] {
  const text = readFileSync(resolve(__dirname, '..', file), 'utf8')
  return [...text.matchAll(/--tag-([a-z]+):\s*(#[\da-f]{6});/g)].map(([, name, hex]) => [name, hex])
}

describe('tag palette tokens', () => {
  const themes = tokens('src/renderer/src/styles/themes.css')

  it('defines one --tag-* variable per palette colour, dark and light', () => {
    expect(themes.map(([name]) => name)).toEqual([...TAG_PALETTE, ...TAG_PALETTE])
  })

  it('matches the values written in design.md', () => {
    expect(tokens('design.md')).toEqual(themes)
  })
})
