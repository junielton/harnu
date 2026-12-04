import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

/**
 * Tabs shell S-10: the window strip (no tab strip on screen) shows and hides with the full-area views and the Folder
 * View. The tab groups stay mounted under them, so if the strip sat in the flow above the groups' host, each time it
 * came or went every covered terminal would lose or gain 30px and its PTY would get a resize (Claude Code redraws).
 * It lives in the cover layer instead, inside the session island (so the floating layout frames it too), over the
 * groups' host, which never changes size. jsdom has no layout, so this reads the order off the template.
 */
const source = readFileSync('src/renderer/src/App.vue', 'utf8')
const app = source.slice(source.indexOf('\n<template>'))
const at = (needle: string): number => {
  const i = app.indexOf(needle)
  expect(i, needle).toBeGreaterThanOrEqual(0)
  return i
}

describe('the window strip', () => {
  it('sits in the cover layer, after the tab groups host, inside the session island', () => {
    const strip = at('<TabWindowStrip')
    expect(strip).toBeGreaterThan(at('data-island="session"'))
    expect(strip).toBeGreaterThan(at('data-test="terminal-pane-host"'))
    expect(strip).toBeLessThan(at('<TakeoverHost'))
    expect(strip).toBeLessThan(at('<FolderView'))
  })
})
