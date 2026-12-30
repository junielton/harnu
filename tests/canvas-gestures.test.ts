import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * T546 — the canvas pane's gestures, selection, renaming, images and keys live in
 * composables. This file holds what exists only because of that split.
 */

const PANE = resolve(__dirname, '../src/renderer/src/components/DiagramPane.vue')

describe('the canvas composables', () => {
  it('the pane component stays small', () => {
    // Newlines, as `wc -l` counts them. New gestures belong in the composables.
    const lines = readFileSync(PANE, 'utf8').split('\n').length - 1
    expect(lines).toBeLessThan(1700)
  })
})
