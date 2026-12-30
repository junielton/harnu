// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setActivePinia, createPinia } from 'pinia'
import type { CanvasDocument } from '../src/main/canvas-core'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  down,
  focusPane,
  key,
  mountPaneReady,
  svgOf,
  unmountPanes
} from './helpers/canvas-pane-harness'

installJsdomSvgShim()

/**
 * T546 — the canvas pane's gestures, selection, renaming, images and keys live in
 * composables. This file holds what exists only because of that split.
 */

const PANE = resolve(__dirname, '../src/renderer/src/components/DiagramPane.vue')

const DOC: CanvasDocument = {
  capycanvas: 1,
  meta: { title: 'Board', createdAt: '2026-08-01T00:00:00.000Z' },
  nodes: [
    {
      id: 'n-a',
      shape: 'box',
      x: 40,
      y: 40,
      width: 132,
      height: 52,
      label: 'Browser',
      origin: 'agent'
    }
  ],
  edges: []
}

beforeEach(() => {
  setActivePinia(createPinia())
  const api: Record<string, unknown> = {
    canvasRead: vi.fn(async (path: string) => ({ ok: true, path, doc: structuredClone(DOC) })),
    canvasWatchStart: vi.fn(async () => undefined),
    canvasWatchStop: vi.fn(async () => undefined),
    onCanvasChanged: () => () => {}
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => () => {})
  })
})

afterEach(() => {
  unmountPanes()
  vi.restoreAllMocks()
})

/** The listeners added to `target` and not removed yet, as `type/capture` labels. */
function trackListeners(target: EventTarget, watches: (type: string) => boolean): () => string[] {
  const add = target.addEventListener.bind(target)
  const remove = target.removeEventListener.bind(target)
  const live: { type: string; fn: unknown; capture: boolean }[] = []
  const captureOf = (options: unknown): boolean =>
    typeof options === 'boolean' ? options : !!(options as EventListenerOptions)?.capture
  const indexOf = (type: string, fn: unknown, capture: boolean): number =>
    live.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture)

  vi.spyOn(target, 'addEventListener').mockImplementation((type, fn, options) => {
    const capture = captureOf(options)
    if (watches(type) && indexOf(type, fn, capture) < 0) {
      live.push({ type, fn, capture })
    }
    add(type, fn, options)
  })
  vi.spyOn(target, 'removeEventListener').mockImplementation((type, fn, options) => {
    const at = indexOf(type, fn, captureOf(options))
    if (at >= 0) live.splice(at, 1)
    remove(type, fn, options)
  })
  return () => live.map((l) => `${l.type}${l.capture ? '/capture' : ''}`).sort()
}

describe('the canvas composables', () => {
  it('the pane component stays small', () => {
    // Newlines, as `wc -l` counts them. New gestures belong in the composables.
    const lines = readFileSync(PANE, 'utf8').split('\n').length - 1
    expect(lines).toBeLessThan(1700)
  })

  it('leaves no listener behind when the pane goes away mid-gesture', async () => {
    // A store follows `storage` for as long as the app runs: not the pane's to remove.
    const onWindow = trackListeners(window, (type) => type !== 'storage')
    // Only the keys on `document`: X6 listens there for the rest of its own drags.
    const onDocument = trackListeners(document, (type) => type === 'keydown')
    const w = await mountPaneReady(['n-a'])
    focusPane(w)
    // A pan in flight, so the listeners a gesture adds are live as well.
    key('h')
    down(svgOf(w), [300, 300])

    expect(onWindow()).toEqual(
      expect.arrayContaining(['blur', 'keydown', 'keyup', 'mousemove/capture', 'mouseup/capture'])
    )
    expect(onDocument()).toEqual(['keydown/capture'])

    w.unmount()

    expect(onWindow()).toEqual([])
    expect(onDocument()).toEqual([])
  })
})
