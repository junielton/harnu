// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import type { Graph } from '@antv/x6'
import { setActivePinia, createPinia } from 'pinia'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import * as path from 'node:path'

const h = vi.hoisted(() => ({ roots: [] as string[] }))

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/markdown-read', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/markdown-read')>()
  return { ...actual, markdownKnownRoots: async () => h.roots }
})

import DiagramPane from '../src/renderer/src/components/DiagramPane.vue'
import { canvasLinkStatus, watchCanvasLinks } from '../src/main/canvas-links'
import { createGithubReader } from '../src/main/automations/github-reader'
import { usePrReaderForTest } from '../src/main/pr-stack'
import { serializeCanvasDocument } from '../src/main/canvas-core'
import { readCanvasFile } from '../src/main/canvas-read'
import { clearRootCache } from '../src/main/data-dir'
import { i18n } from '@renderer/i18n'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import { realTmpdir } from './helpers/tmp'

installJsdomSvgShim()

/**
 * Canvas links S-4 (AC-26): what a mounted pane asks for. The pane is the real one, what answers it
 * is the real main-process watch over real card files, and the GitHub reads are counted at the
 * shared reader's `gh` runner.
 */

let base: string
let repo: string
let board: string
let reads: number
/** Every list a pane asked with, as `kind:ref` sorted. */
let asked: string[][]
let visibility: DocumentVisibilityState
let pane: VueWrapper | null

type Changed = { paneId: string; states: unknown[] }
const listeners = new Set<(p: Changed) => void>()

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    stdio: 'ignore'
  })
}

function put(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

function putBoard(links: { kind: 'card' | 'pr' | 'file'; ref: string }[], boxes: number): void {
  put(
    board,
    serializeCanvasDocument({
      capycanvas: 1,
      meta: {},
      nodes: Array.from({ length: boxes }, (_, i) => ({
        id: `n${i}`,
        shape: 'box',
        x: 0,
        y: i * 100,
        width: 280,
        height: 80,
        label: `Box ${i}`,
        origin: 'operator' as const,
        props: { links: links.map((l) => ({ ...l, by: 'operator' as const })) }
      })),
      edges: []
    })
  )
}

/** Real file, git and draw work, under a faked clock, is waited for in real time. */
async function until(what: string, ok: () => boolean): Promise<void> {
  const deadline = performance.now() + 20_000
  while (!ok()) {
    if (performance.now() > deadline) throw new Error(`timed out: ${what}`)
    await flushPromises()
    await new Promise((r) => setImmediate(r))
    await vi.advanceTimersByTimeAsync(1)
  }
}

/** Fake time passes, and what it started is given the time to finish. */
async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  const deadline = performance.now() + 150
  while (performance.now() < deadline) {
    await flushPromises()
    await new Promise((r) => setImmediate(r))
  }
}

async function open(concealed: boolean): Promise<VueWrapper> {
  const w = mount(DiagramPane, {
    props: {
      pane: { id: 'h-1', type: 'canvas' as const, cwd: repo, ratio: 1, filePath: board },
      worktreePath: repo,
      concealed
    },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  pane = w
  await until('the board is drawn', () => (w.element.textContent ?? '').includes('Box'))
  await pass(1000)
  return w
}

function see(state: DocumentVisibilityState): void {
  visibility = state
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  base = mkdtempSync(path.join(realTmpdir(), 'harnu-link-pane-'))
  repo = path.join(base, 'example-web')
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'remote', 'add', 'origin', 'https://github.com/example-org/example-web.git')
  put(
    path.join(repo, '.harnu', 'memory', 'roadmap', 'T1-made-up.md'),
    '---\nid: T1\ntitle: Made up\nstatus: ready\n---\n'
  )
  board = path.join(repo, '.harnu', 'out', 'canvas', 'board.harnucanvas.json')
  h.roots = [repo]
  clearRootCache()

  reads = 0
  asked = []
  visibility = 'visible'
  pane = null
  listeners.clear()
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility
  })
  usePrReaderForTest(
    createGithubReader({
      runGh: async (args) => {
        if (args[3] === 'open') reads++
        return { stdout: '[{"number":1,"state":"OPEN","headRefName":"a"}]', stderr: '' }
      },
      now: () => Date.now(),
      throttle: () => 'normal',
      readsPaused: () => false,
      setTimeout: () => null,
      clearTimeout: () => {}
    })
  )
  const api = {
    canvasRead: async (p: string) => readCanvasFile(p),
    canvasWatchStart: async () => {},
    canvasWatchStop: async () => {},
    onCanvasChanged: () => () => {},
    canvasLinksWatch: async (p: string, links: { kind: string; ref: string }[], paneId: string) => {
      asked.push(links.map((l) => `${l.kind}:${l.ref}`).sort())
      return watchCanvasLinks(`1:${paneId}`, p, links, (states) => {
        for (const cb of [...listeners]) cb({ paneId, states })
      })
    },
    onCanvasLinksChanged: (cb: (p: Changed) => void) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    markdownRead: async () => ({ ok: false as const, code: 'not-found', error: 'x' }),
    helpersGet: async () => null,
    helpersSet: () => undefined
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t: Record<string, unknown>, k: string) {
      return k in t ? t[k] : () => () => {}
    }
  })
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})

afterEach(() => {
  pane?.unmount()
  canvasLinkStatus.closeAll()
  vi.useRealTimers()
  usePrReaderForTest(null)
  delete (document as unknown as { visibilityState?: unknown }).visibilityState
  rmSync(base, { recursive: true, force: true })
})

const LINKS = [
  { kind: 'card' as const, ref: 'T1' },
  { kind: 'pr' as const, ref: '1' },
  { kind: 'file' as const, ref: 'docs/plan.md' }
]
const SET = ['card:T1', 'pr:1']

describe('asks only while seen', () => {
  it('asks nothing out of sight, once on coming back, and again only after the age', async () => {
    putBoard(LINKS, 10)
    const w = await open(true)
    await pass(600_000)
    expect(asked).toEqual([])
    expect(reads).toBe(0)

    await w.setProps({ concealed: false })
    await until('it asks', () => asked.length === 1 && reads === 1)
    await pass(30_000)
    // Ten boxes with the same two links are one question.
    expect(asked).toEqual([SET])
    expect(reads).toBe(1)

    await w.setProps({ concealed: true })
    await until('it lets go', () => asked.length === 2)
    await pass(600_000)
    expect(asked.slice(1)).toEqual([[]])
    expect(reads).toBe(1)

    await w.setProps({ concealed: false })
    await until('it asks on coming back', () => asked.length === 3 && reads === 2)
    await pass(10_000)
    expect(asked.slice(2)).toEqual([SET])

    // Gone and back inside the age: the states are asked of the app, and GitHub is not.
    await w.setProps({ concealed: true })
    await pass(5_000)
    await w.setProps({ concealed: false })
    await until('it asks again', () => asked.length === 5)
    await pass(30_000)
    expect(reads).toBe(2)
    await pass(30_000)
    await until('the age has passed', () => reads === 3)
    await pass(30_000)
    expect(reads).toBe(3)
    expect(asked).toHaveLength(5)
  }, 60_000)

  it('a hidden or minimised window is out of sight too', async () => {
    putBoard(LINKS, 1)
    await open(false)
    await until('it asks', () => asked.length === 1 && reads === 1)
    see('hidden')
    await until('it lets go', () => asked.length === 2)
    await pass(600_000)
    expect(asked).toEqual([SET, []])
    expect(reads).toBe(1)
    see('visible')
    await until('it asks on coming back', () => asked.length === 3 && reads === 2)
    await pass(10_000)
    expect(asked.slice(2)).toEqual([SET])
  }, 60_000)

  it('a pane that closes lets go, and a board with no card or pull request link never asks', async () => {
    putBoard(LINKS, 1)
    const w = await open(false)
    await until('it asks', () => asked.length === 1)
    w.unmount()
    pane = null
    await until('it lets go', () => asked.length === 2)
    expect(asked[1]).toEqual([])
    await pass(600_000)
    expect(reads).toBe(1)
    expect(canvasLinkStatus.open()).toEqual({ panes: 0, watchers: 0, timers: 0 })

    asked.length = 0
    putBoard([{ kind: 'file', ref: 'docs/plan.md' }], 1)
    await open(false)
    await pass(600_000)
    expect(asked).toEqual([])
    expect(reads).toBe(1)
  }, 60_000)
})

describe('keeps what it says current', () => {
  const chip = (w: VueWrapper, at: number): string =>
    w.element.querySelectorAll('[data-canvas-link-chip]')[at]?.getAttribute('aria-label') ?? ''

  it('in the words of the language the app changes to', async () => {
    putBoard(LINKS, 1)
    const w = await open(false)
    const en = i18n.global.t('diagramPane.links.state.open')
    await until('the state is drawn', () => chip(w, 1) === `#1 · ${en}`)
    const before = i18n.global.locale.value
    try {
      i18n.global.locale.value = 'pt-BR'
      const pt = i18n.global.t('diagramPane.links.state.open')
      expect(pt).not.toBe(en)
      await until('the words change', () => chip(w, 1) === `#1 · ${pt}`)
    } finally {
      i18n.global.locale.value = before
    }
  }, 60_000)

  it('and asks again when a link is added or removed on the board', async () => {
    putBoard([{ kind: 'card', ref: 'T1' }], 1)
    const w = await open(false)
    await until('it asks', () => asked.length === 1)
    const node = (w.vm as unknown as { graph: Graph }).graph.getCellById('n0')
    const withLinks = (links: { kind: string; ref: string }[]): void => {
      const data = node.getData() as { props: Record<string, unknown> }
      node.setData(
        { ...data, props: { ...data.props, links: links.map((l) => ({ ...l, by: 'operator' })) } },
        { overwrite: true }
      )
    }
    withLinks(LINKS.slice(0, 2))
    await until('it asks for both', () => asked.length === 2)
    expect(asked[1]).toEqual(SET)
    withLinks(LINKS.slice(1, 2))
    await until('it asks for the one left', () => asked.length === 3)
    expect(asked[2]).toEqual(['pr:1'])
  }, 60_000)
})
