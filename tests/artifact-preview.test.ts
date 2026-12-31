// @vitest-environment jsdom
/**
 * Artifacts S-5: the preview (docs/specs/2026-12-30-artifacts/spec.md, AC-30, AC-31, AC-32, AC-83).
 *
 * A real git checkout, the real store, the real preview maker, the real IPC handlers and the real popover. Only the
 * window that draws a board and the native view of a page are stood in for. The popover's look and place in the
 * running app are captures (AC-29, AC-33).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import { bootShell, fakeApi, resetShell, settle, type ShellEnv } from './helpers/tab-shell-env'
import { installJsdomSvgShim } from './helpers/jsdom-svg'

vi.mock('@xterm/xterm', async () => ({
  Terminal: (await import('./helpers/tab-shell-env')).FakeTerminal
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: async () => {},
  measureCells: () => ({ cols: 80, rows: 24 }),
  measureXtermCells: () => ({ cols: 80, rows: 24 })
}))
vi.mock('../src/renderer/src/lib/terminal-gpu-renderer', () => ({
  acquireGpuRenderer: () => {},
  releaseGpuRenderer: () => {}
}))
vi.mock('../src/renderer/src/lib/terminal-file-links', () => ({
  registerFileLinkProvider: () => () => {}
}))
vi.mock('../src/renderer/src/lib/terminalKeymap', () => ({ installTerminalKeymap: () => {} }))

const ipc = vi.hoisted(() => new Map<string, (e: unknown, args: unknown) => unknown>())
const invoked = vi.hoisted(() => [] as Array<[string, unknown]>)
/** The views the stand-in built and its window: from the same copy of the fake the mock hands out. */
const native = vi.hoisted(() => ({}) as typeof import('./helpers/fake-browser-electron'))
vi.mock('electron', async () => {
  const helper = await import('./helpers/fake-browser-electron')
  Object.assign(native, { views: helper.views, win: helper.win })
  const fake = helper.electronMock
  return {
    ...fake,
    // A shot of a page: the view host asks for one, and writes what it gets.
    nativeImage: {
      createFromBuffer: () => ({
        isEmpty: () => false,
        getSize: () => ({ width: 100, height: 100 })
      })
    },
    session: {
      fromPartition: () => ({
        ...fake.session.fromPartition(),
        protocol: { handle: () => undefined, isProtocolHandled: () => true }
      })
    },
    ipcMain: {
      handle: (channel: string, run: (e: unknown, args: unknown) => unknown) =>
        void ipc.set(channel, run),
      on: () => {}
    },
    app: { getPath: () => '/nowhere', isPackaged: false, commandLine: fake.app.commandLine },
    contextBridge: { exposeInMainWorld: () => {} },
    ipcRenderer: {
      on: () => {},
      off: () => {},
      send: () => {},
      invoke: async (channel: string, payload: unknown) => void invoked.push([channel, payload])
    },
    webUtils: {},
    webFrame: { getZoomFactor: () => 1, setZoomFactor: () => {} }
  }
})
vi.mock('@electron-toolkit/preload', () => ({ electronAPI: {} }))

/** Every source the markdown renderer was asked to render. */
const rendered = vi.hoisted(() => [] as string[])
vi.mock('../src/renderer/src/lib/markdown', async (orig) => {
  const real = await orig<typeof import('../src/renderer/src/lib/markdown')>()
  return {
    ...real,
    renderMarkdown: (...args: Parameters<typeof real.renderMarkdown>) => {
      rendered.push(args[0])
      return real.renderMarkdown(...args)
    }
  }
})

const sidebar = vi.hoisted(() => ({
  projects: [] as Array<{ path: string; agentDenied?: boolean }>
}))
vi.mock('../src/main/user-projects', async (orig) => ({
  ...(await orig<typeof import('../src/main/user-projects')>()),
  readUserProjects: async () => ({ projects: sidebar.projects })
}))
vi.mock('../src/main/claude-reader', async (orig) => ({
  ...(await orig<typeof import('../src/main/claude-reader')>()),
  scanFolders: async () => []
}))

import {
  createArtifactStore,
  onArtifactContent,
  pictureTicket,
  resetArtifactStores,
  savePicture,
  type RecordInput
} from '../src/main/artifacts/store'
import {
  readPreview,
  startArtifactPreviews,
  type PageTab,
  type PreviewPages
} from '../src/main/artifacts/preview'
import { registerArtifactIpc } from '../src/main/artifacts/ipc'
import { createWalkStore } from '../src/main/walk/walk-store'
import { emptyCanvasDocument } from '../src/main/canvas-core'
import { previewHead, previewPlacement } from '../src/renderer/src/lib/artifacts-view'
import type { WalkScript } from '../src/shared/walk-schema'
import type { ArtifactRecord } from '../src/shared/artifacts'
import { done, startRun, type Run } from '../src/shared/walk-machine'

// jsdom has no layout, and the markdown pane's editor measures ranges.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList
installJsdomSvgShim()

/* ---- A repo with one artifact of each kind ------------------------------------------------- */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWmV8QAAAABJRU5ErkJggg==',
  'base64'
)
const PNG_URL = `data:image/png;base64,${PNG.toString('base64')}`

const BOARD = JSON.stringify({
  ...emptyCanvasDocument('2026-12-01T10:00:00.000Z'),
  nodes: [
    { id: 'n1', shape: 'box', x: 0, y: 0, width: 120, height: 56, label: 'Queue', origin: 'agent' }
  ]
})

const SCRIPT = {
  title: 'Replay checks',
  purpose: 'check',
  source: { kind: 'branch', branch: 'main' },
  checks: ['Open the list', 'Retry a row'].map((title, i) => ({
    id: `c${i + 1}`,
    title,
    why: 'So the queue is visible.',
    where: { text: 'The dashboard' },
    do: [{ text: 'Open it', see: 'A list' }],
    passes: 'A list shows.',
    nothingFromHere: 'It needs eyes.'
  }))
} as unknown as WalkScript

let base: string
let repo: string
const stops: Array<() => void> = []

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'pipe' })
}

function file(rel: string, body: string | Buffer, root = repo): string {
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, body)
  return abs
}

const store = (): ReturnType<typeof createArtifactStore> => createArtifactStore(repo)

async function record(target: RecordInput['target'], sessionId = 's1'): Promise<ArtifactRecord> {
  return (await store().record({
    worktree: repo,
    via: 'open_file',
    sessionId,
    sessionName: `Session ${sessionId}`,
    target
  }))!
}

const makers = {
  doc: () => record({ file: file('.harnu/out/notes.md', '# Release notes\n\nThe queue.\n') }),
  image: () => record({ file: file('.harnu/out/shot.png', PNG) }),
  canvas: () => record({ file: file('.harnu/out/canvas/flow.harnucanvas.json', BOARD) }),
  page: () => record({ file: file('.harnu/out/panel.html', '<title>Panel</title><p>hi</p>') }),
  walk: async () => {
    const made = await createWalkStore(repo).createWalk(SCRIPT, { sessionId: 's1' })
    return record({ walkId: made.walkId, title: SCRIPT.title })
  }
}

const recordDir = (id: string): string => join(store().dir, id)
const picture = (id: string): string => join(recordDir(id), 'preview.png')

/* ---- The window that draws, and the views that show pages ----------------------------------- */

interface Rig {
  dispatched: Array<{ command: string; payload: Record<string, unknown> }>
  captures: string[]
  tabs: PageTab[]
  load(tab: PageTab): void
  draw: (command: string) => unknown
  shoot: () => Promise<Buffer | null>
}

function rig(): Rig {
  const loaded = new Set<(tab: PageTab) => void>()
  const out: Rig = {
    dispatched: [],
    captures: [],
    tabs: [],
    load(tab) {
      for (const listener of loaded) listener(tab)
    },
    draw: () => ({
      ok: true,
      data: PNG.toString('base64'),
      width: 1,
      height: 1,
      scale: 1,
      problems: []
    }),
    shoot: async () => PNG
  }
  const pages: PreviewPages = {
    showing: () => out.tabs,
    onLoaded: (listener) => {
      loaded.add(listener)
      return () => void loaded.delete(listener)
    },
    capture: async (paneId) => {
      out.captures.push(paneId)
      return out.shoot()
    }
  }
  stops.push(
    startArtifactPreviews({
      bridge: {
        dispatch: async (command: string, payload: unknown) => {
          out.dispatched.push({ command, payload: payload as Record<string, unknown> })
          return out.draw(command)
        }
      } as never,
      pages,
      settleMs: 0,
      retryMs: 5
    })
  )
  return out
}

const pageTab = (rec: ArtifactRecord, over: Partial<PageTab> = {}): PageTab => ({
  paneId: 'bp-1',
  tabId: 'tab-1',
  folder: repo,
  file: join(repo, rec.source!.path),
  loading: false,
  ...over
})

/** Long enough for a still picture to be drawn and written. */
const made = (): Promise<void> => settle(80)
const preview = (rec: ArtifactRecord): ReturnType<typeof readPreview> =>
  readPreview({ id: rec.id, folder: repo })

beforeEach(() => {
  base = mkRealTmp('harnu-artifact-preview-')
  repo = join(base, 'example-web')
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'dev@example.com')
  git(repo, 'config', 'user.name', 'Dev')
  writeFileSync(join(repo, '.gitignore'), '.harnu/\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'init')
  sidebar.projects = [{ path: repo }]
  resetArtifactStores()
  ipc.clear()
})

afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  rmSync(base, { recursive: true, force: true })
})

/* ---- The popover ----------------------------------------------------------------------------- */

// The first load of the shell transforms the whole renderer, which can outlast one test's time limit.
beforeAll(async () => {
  await import('../src/renderer/src/components/TabLayout.vue')
  await import('../src/renderer/src/lib/tab-sync')
}, 60_000)

type Api = Record<string, ReturnType<typeof vi.fn>>
let env: ShellEnv
let api: Api
let changed: ((change: { id: string; reason: string }) => void) | null = null

async function boot(): Promise<void> {
  vi.resetModules()
  changed = null
  ipc.clear()
  stops.push(
    registerArtifactIpc({
      isTrusted: () => true,
      send: (_channel, change) => changed?.(change),
      dispatch: async () => ({}),
      openPage: async () => ({ ok: false, error: 'NOT_UNDER_TEST' }) as never,
      knownFolder: async () => true,
      trash: async (dir) => rmSync(dir, { recursive: true, force: true })
    })
  )
  const invoke = (channel: string): ReturnType<typeof vi.fn> =>
    vi.fn(async (args: unknown) =>
      structuredClone(await ipc.get(channel)!({ senderFrame: { url: 'app://' } }, args))
    )
  const saved = new Map<string, unknown>()
  api = fakeApi({
    artifactsList: invoke('artifacts:list'),
    artifactsPreview: invoke('artifacts:preview'),
    artifactsSeen: invoke('artifacts:seen'),
    artifactsOpen: vi.fn(async () => ({ ok: false, error: 'NOT_UNDER_TEST' })),
    onArtifactsChanged: vi.fn((cb: NonNullable<typeof changed>) => {
      changed = cb
      return () => {}
    }),
    tabLayoutsGet: vi.fn(async (folder: string) => saved.get(folder) ?? null),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void saved.set(folder, layout)),
    adaptersGates: vi.fn(async () => ({ claude: { resume: true } })),
    markdownRead: vi.fn(async (path: string) => ({ ok: true, path, content: '# x', kind: 'text' }))
  }) as Api
  resetShell(api)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  env = await bootShell({ [repo]: ['s1', 's2'] })
  env.sessions.select('s1')
  await settle(40)
}

afterEach(() => {
  env?.wrapper.unmount()
  env = undefined as never
  localStorage.clear()
  vi.restoreAllMocks()
})

const $ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T => {
  const el = root.querySelector<T>(selector)
  if (!el) throw new Error(`nothing matches ${selector}`)
  return el
}
const $$ = (selector: string, root: ParentNode = document): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(selector)
]

const seal = (): HTMLElement => $('[data-terminal-session="s1"] [data-testid="terminal-seal"]')
const panel = (): HTMLElement => $('[data-testid="artifacts-index"]')
const search = (): HTMLInputElement => $<HTMLInputElement>('[data-artifacts-search]')
const toggle = (): HTMLButtonElement => $<HTMLButtonElement>('[data-preview-toggle]', panel())
const pv = (): HTMLElement | null => document.querySelector('[data-testid="artifact-preview"]')
const art = (): HTMLElement => $('[data-preview-art]', pv()!)
const pvName = (): string => $('[data-preview-name]', pv()!).textContent!.trim()
const rows = (): HTMLElement[] => $$('[data-artifact-row]', panel())
const row = (name: string): HTMLElement =>
  rows().find((r) => $('[data-row-name]', r).textContent!.trim() === name)!

/** The seal sits at the right of a wide window, so there is room for the preview beside the list. */
function placeSeal(right: number): void {
  const box = { left: right - 24, right, top: 20, bottom: 40, width: 24, height: 20, x: 0, y: 0 }
  seal().getBoundingClientRect = () => ({ ...box, toJSON: () => box }) as DOMRect
}

/** Main reads git to list the records, so the seal comes a moment after the boot. */
async function sealDrawn(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (document.querySelector('[data-testid="terminal-seal"]')) return
    await settle(20)
  }
}
async function openIndex(sealRight = 1000): Promise<void> {
  await sealDrawn()
  placeSeal(sealRight)
  seal().click()
  await settle(40)
}
async function turnOn(): Promise<void> {
  toggle().click()
  await settle(60)
}
function keyDown(on: Element, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  on.dispatchEvent(event)
  return event
}
const altP = (on: Element): KeyboardEvent => keyDown(on, { key: 'p', code: 'KeyP', altKey: true })
const hover = (name: string): void => {
  row(name).dispatchEvent(new MouseEvent('mouseenter'))
}

/* ---- AC-30 ------------------------------------------------------------------------------------ */

describe('follows the row without side effects', () => {
  it('shows the hovered or focused row after 120 ms, keeps the focus and the dot', async () => {
    const image = await makers.image()
    const doc = await makers.doc()
    await boot()
    await openIndex()
    await turnOn()
    // The newest record leads the list and is highlighted.
    expect(pvName()).toBe(doc.title)
    expect(document.activeElement).toBe(search())

    hover(image.title)
    await settle(60)
    expect(pvName()).toBe(doc.title)
    await settle(140)
    expect(pvName()).toBe(image.title)
    expect(document.activeElement).toBe(search())

    // The keyboard: focus on a row, then the arrows from the search.
    $<HTMLButtonElement>('[data-row-open]', row(doc.title)).focus()
    await settle(220)
    expect(pvName()).toBe(doc.title)
    search().focus()
    keyDown(search(), { key: 'ArrowDown' })
    await settle(220)
    expect(pvName()).toBe(image.title)
    expect(document.activeElement).toBe(search())

    // Nothing was marked seen, and both rows keep their dot.
    expect(api.artifactsSeen).not.toHaveBeenCalled()
    expect((await store().read()).map((r) => r.seenAt)).toEqual([null, null])
    expect($$('[data-dot]', panel()).map((d) => d.dataset.state)).toEqual(['new', 'new'])
  })

  it('takes no focus and no press: the art is inert', async () => {
    await makers.doc()
    await boot()
    await openIndex()
    await turnOn()
    expect(art().hasAttribute('inert')).toBe(true)
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    pv()!.dispatchEvent(press)
    await settle()
    expect(press.defaultPrevented).toBe(true)
    // A press on the preview is not a press outside the index.
    expect(panel()).toBeTruthy()
    expect(
      pv()!.querySelectorAll('button:not([data-preview-art] button), [tabindex]')
    ).toHaveLength(0)
  })
})

/* ---- AC-31 ------------------------------------------------------------------------------------ */

describe('one preview per kind', () => {
  it('a doc: the first 64 KiB of its source, as markdown', async () => {
    const source = file('.harnu/out/long.md', `# Long\n\n${'a'.repeat(70_000)}THE-END\n`)
    const rec = await record({ file: source })
    const got = await preview(rec)
    expect(got).toMatchObject({ kind: 'doc', markdown: true, base: dirname(source) })
    const text = (got as { text: string }).text
    expect(text.startsWith('# Long')).toBe(true)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(64 * 1024)
    expect(text).not.toContain('THE-END')
  })

  it('a doc that is not markdown stays plain, and a binary one is not shown', async () => {
    const plain = await record({ file: file('.harnu/out/log.txt', '# not a heading\n') })
    expect(await preview(plain)).toMatchObject({ kind: 'doc', markdown: false })
    const binary = await record({ file: file('.harnu/out/blob.bin', Buffer.from([1, 0, 2, 0])) })
    expect(await preview(binary)).toEqual({ kind: 'none' })
  })

  it('an image: the file as it is', async () => {
    const rec = await makers.image()
    expect(await preview(rec)).toEqual({ kind: 'image', url: PNG_URL })
  })

  it('a canvas: a still drawn by the view_canvas route when it is recorded', async () => {
    const r = rig()
    const rec = await makers.canvas()
    await made()
    expect(r.dispatched.map((d) => d.command)).toEqual(['canvas.picture'])
    expect(r.dispatched[0]!.payload.dir).toBe(join(recordDir(rec.id), 'files'))
    expect(readFileSync(picture(rec.id))).toEqual(PNG)
    expect(await preview(rec)).toEqual({ kind: 'canvas', url: PNG_URL })
  })

  it('draws nothing for a doc, an image or a walk', async () => {
    const r = rig()
    await makers.doc()
    await makers.image()
    await makers.walk()
    await made()
    expect(r.dispatched).toEqual([])
    expect(r.captures).toEqual([])
  })

  it('a page: captured from its tab once it has loaded', async () => {
    const r = rig()
    const rec = await makers.page()
    await made()
    expect(r.captures).toEqual([])
    const tab = pageTab(rec)
    r.tabs = [tab]
    r.load(tab)
    await made()
    expect(r.captures).toEqual(['bp-1'])
    expect(await preview(rec)).toEqual({ kind: 'page', url: PNG_URL })
  })

  it('a page already loaded when it is recorded is captured too, and a loading one waits', async () => {
    const r = rig()
    const source = join(repo, '.harnu/out/panel.html')
    r.tabs = [{ paneId: 'bp-1', tabId: 'tab-1', folder: repo, file: source, loading: true }]
    const rec = await makers.page()
    await made()
    expect(r.captures).toEqual([])
    r.tabs = [{ ...r.tabs[0]!, loading: false }]
    await record({ file: source })
    await made()
    expect(r.captures).toEqual(['bp-1'])
    expect(await preview(rec)).toEqual({ kind: 'page', url: PNG_URL })
  })

  it('a page shown from its kept copy is captured for the same artifact', async () => {
    const r = rig()
    const rec = await makers.page()
    const tab = pageTab(rec, { file: join(store().dir, rec.snapshot!) })
    r.tabs = [tab]
    r.load(tab)
    await made()
    expect(await preview(rec)).toEqual({ kind: 'page', url: PNG_URL })
  })

  it('a tab that shows another file is not captured for it', async () => {
    const r = rig()
    const rec = await makers.page()
    const tab = pageTab(rec, { file: file('.harnu/out/other.html', '<p>other</p>') })
    r.tabs = [tab]
    r.load(tab)
    await made()
    expect(r.captures).toEqual([])
    expect(await preview(rec)).toEqual({ kind: 'none' })
  })

  it('a walk: its progress and checks', async () => {
    const rec = await makers.walk()
    expect(await preview(rec)).toEqual({
      kind: 'walk',
      done: 0,
      total: 2,
      checks: [
        { title: 'Open the list', done: false },
        { title: 'Retry a row', done: false }
      ]
    })
  })

  it('the popover draws each of them', async () => {
    const r = rig()
    const walk = await makers.walk()
    const page = await makers.page()
    const tab = pageTab(page)
    r.tabs = [tab]
    r.load(tab)
    const canvas = await makers.canvas()
    const image = await makers.image()
    const doc = await makers.doc()
    await made()
    await boot()
    await openIndex()
    await turnOn()

    const show = async (rec: ArtifactRecord): Promise<HTMLElement> => {
      hover(rec.title)
      await settle(220)
      expect(pvName()).toBe(rec.title)
      return art()
    }

    let shown = await show(doc)
    expect(shown.dataset.previewArt).toBe('doc')
    expect($('h1', shown).textContent).toContain('Release notes')

    shown = await show(image)
    expect(shown.dataset.previewArt).toBe('image')
    expect($('img', shown).getAttribute('src')).toBe(PNG_URL)

    shown = await show(canvas)
    expect(shown.dataset.previewArt).toBe('canvas')
    expect($('img', shown).getAttribute('src')).toBe(PNG_URL)
    expect(shown.textContent).not.toContain('Still picture')

    shown = await show(page)
    expect(shown.dataset.previewArt).toBe('page')
    expect($('img', shown).getAttribute('src')).toBe(PNG_URL)
    expect(shown.textContent).toContain('Still picture, not the live page')

    shown = await show(walk)
    expect(shown.dataset.previewArt).toBe('walk')
    expect(shown.textContent).toContain('0 of 2 checks done')
    expect(shown.textContent).toContain('Open the list')
    expect(shown.textContent).toContain('Retry a row')
  })

  it('a picture made while the preview shows its row appears without moving', async () => {
    const r = rig()
    const rec = await makers.page()
    await boot()
    await openIndex()
    await turnOn()
    expect(art().dataset.previewArt).toBe('none')
    const tab = pageTab(rec)
    r.tabs = [tab]
    r.load(tab)
    await settle(150)
    expect(art().dataset.previewArt).toBe('page')
  })
})

/* ---- AC-32 ------------------------------------------------------------------------------------ */

describe('nothing to show', () => {
  it('a page never loaded has no picture', async () => {
    rig()
    const rec = await makers.page()
    await made()
    expect(existsSync(picture(rec.id))).toBe(false)
    expect(await preview(rec)).toEqual({ kind: 'none' })
  })

  it.each([
    ['throws', () => Promise.reject(new Error('no window'))],
    ['answers no picture', () => ({ ok: false, error: 'DRAW_FAILED' })]
  ])('a canvas whose drawing %s still records, and has nothing', async (_how, draw) => {
    const r = rig()
    r.draw = draw
    const rec = await makers.canvas()
    await made()
    expect(rec.id).toMatch(/^art-/)
    expect((await store().read()).map((x) => x.id)).toEqual([rec.id])
    expect(await preview(rec)).toEqual({ kind: 'none' })
  })

  it.each([
    ['throws', () => Promise.reject(new Error('not painted'))],
    ['gives nothing', async () => null],
    ['never answers', () => new Promise<null>(() => {})]
  ])('a capture that %s writes no picture and breaks nothing', async (_how, shoot) => {
    const r = rig()
    r.shoot = shoot
    const rec = await makers.page()
    const tab = pageTab(rec)
    r.tabs = [tab]
    r.load(tab)
    await made()
    expect(existsSync(picture(rec.id))).toBe(false)
    expect(await preview(rec)).toEqual({ kind: 'none' })
  })

  it('tries again while the page has not painted', async () => {
    const r = rig()
    let tries = 0
    r.shoot = async () => (++tries < 3 ? null : PNG)
    const rec = await makers.page()
    const tab = pageTab(rec)
    r.tabs = [tab]
    r.load(tab)
    await made()
    expect(tries).toBe(3)
    expect(await preview(rec)).toEqual({ kind: 'page', url: PNG_URL })
  })

  it('a new recording deletes the old picture before it is over', async () => {
    const source = join(repo, '.harnu/out/panel.html')
    const r = rig()
    const rec = await makers.page()
    const tab = pageTab(rec)
    r.tabs = [tab]
    r.load(tab)
    await made()
    expect(existsSync(picture(rec.id))).toBe(true)

    r.tabs = []
    writeFileSync(source, '<title>Panel</title><p>changed</p>')
    await record({ file: source })
    expect(existsSync(picture(rec.id))).toBe(false)
    expect(await preview(rec)).toEqual({ kind: 'none' })
  })

  it('a reopen that copies a changed source drops the picture of the old one', async () => {
    const source = join(repo, '.harnu/out/panel.html')
    const rec = await makers.page()
    await savePicture(store().dir, rec.id, pictureTicket(store().dir, rec.id), PNG)
    writeFileSync(source, '<title>Panel</title><p>much longer than before</p>')
    await store().refresh(rec.id)
    expect(existsSync(picture(rec.id))).toBe(false)
  })

  it('a picture started before a new recording is not written after it', async () => {
    const rec = await makers.page()
    const ticket = pictureTicket(store().dir, rec.id)
    await record({ file: join(repo, '.harnu/out/panel.html') })
    expect(await savePicture(store().dir, rec.id, ticket, PNG)).toBe(false)
    expect(existsSync(picture(rec.id))).toBe(false)
  })

  it('a removed artifact gets no picture, and its folder does not come back', async () => {
    const rec = await makers.page()
    const ticket = pictureTicket(store().dir, rec.id)
    await store().remove(rec.id, async (dir) => rmSync(dir, { recursive: true, force: true }))
    expect(await savePicture(store().dir, rec.id, ticket, PNG)).toBe(false)
    expect(existsSync(recordDir(rec.id))).toBe(false)
  })

  it('a listener of the store that throws does not fail the recording', async () => {
    stops.push(
      onArtifactContent(() => {
        throw new Error('boom')
      })
    )
    await expect(makers.doc()).resolves.toMatchObject({ kind: 'doc' })
  })

  it('an unknown id, and a record with neither source nor copy, give nothing', async () => {
    expect(await readPreview({ id: 'art-00000000', folder: repo })).toEqual({ kind: 'none' })
    const rec = await makers.doc()
    unlinkSync(join(repo, rec.source!.path))
    rmSync(join(recordDir(rec.id), 'files'), { recursive: true, force: true })
    expect(await preview(rec)).toEqual({ kind: 'none' })
  })

  it('the popover says so and keeps its size', async () => {
    rig()
    const page = await makers.page()
    const doc = await makers.doc()
    await boot()
    await openIndex()
    await turnOn()
    const box = (): string => `${pv()!.style.width} ${pv()!.style.height}`
    const full = box()
    expect(full).toBe('296px 320px')

    hover(page.title)
    await settle(220)
    expect(art().dataset.previewArt).toBe('none')
    expect(art().textContent).toContain('No preview')
    expect(art().textContent).toContain('The picture could not be made. Open it to see it.')
    expect(box()).toBe(full)

    // A doc whose file and copy are gone says something else, at the same size.
    unlinkSync(join(repo, doc.source!.path))
    rmSync(join(recordDir(doc.id), 'files'), { recursive: true, force: true })
    hover(doc.title)
    await settle(220)
    expect(art().textContent).toContain('There is nothing to show. Open it to see it.')
    expect(box()).toBe(full)

    // And with no row at all.
    search().value = 'zzz'
    search().dispatchEvent(new Event('input', { bubbles: true }))
    await settle(220)
    expect(rows()).toHaveLength(0)
    expect(art().textContent).toContain('Nothing to preview.')
    expect(box()).toBe(full)
  })
})

/* ---- What a preview may read and write --------------------------------------------------------- */

describe('a preview never goes through a link or into a secret', () => {
  const secret = (): string => file('.env', 'TOKEN=hunter2\n', join(base, 'elsewhere'))

  it('a source turned into a link to a secret is not read: the kept copy is', async () => {
    const rec = await makers.doc()
    const source = join(repo, rec.source!.path)
    unlinkSync(source)
    symlinkSync(secret(), source)
    const got = await preview(rec)
    expect((got as { text: string }).text).toContain('Release notes')
    expect(JSON.stringify(got)).not.toContain('hunter2')
  })

  it('a source in a blocked folder is not read', async () => {
    const rec = await makers.doc()
    writeFileSync(join(repo, rec.source!.path), '# Changed after the block\n')
    sidebar.projects = [{ path: join(repo, '.harnu', 'out'), agentDenied: true }]
    const got = await preview(rec)
    expect(JSON.stringify(got)).not.toContain('Changed after the block')
  })

  it('a copy that is a link out of the store is not read', async () => {
    const rec = await makers.doc()
    unlinkSync(join(repo, rec.source!.path))
    const kept = join(store().dir, rec.snapshot!)
    unlinkSync(kept)
    symlinkSync(secret(), kept)
    expect(await preview(rec)).toEqual({ kind: 'none' })
  })

  it('a files directory that is a link is not read', async () => {
    const rec = await makers.doc()
    unlinkSync(join(repo, rec.source!.path))
    const files = join(recordDir(rec.id), 'files')
    const moved = join(base, 'moved')
    renameSync(files, moved)
    symlinkSync(moved, files)
    expect(await preview(rec)).toEqual({ kind: 'none' })
  })

  it('a picture that is a link is not read, and a new one replaces the link itself', async () => {
    const rec = await makers.page()
    const target = secret()
    symlinkSync(target, picture(rec.id))
    expect(await preview(rec)).toEqual({ kind: 'none' })
    expect(await savePicture(store().dir, rec.id, pictureTicket(store().dir, rec.id), PNG)).toBe(
      true
    )
    expect(lstatSync(picture(rec.id)).isSymbolicLink()).toBe(false)
    expect(readFileSync(target, 'utf8')).toBe('TOKEN=hunter2\n')
  })

  it('a record directory that is a link takes no picture', async () => {
    const rec = await makers.page()
    const moved = join(base, 'moved-record')
    renameSync(recordDir(rec.id), moved)
    symlinkSync(moved, recordDir(rec.id))
    const ticket = pictureTicket(store().dir, rec.id)
    expect(await savePicture(store().dir, rec.id, ticket, PNG)).toBe(false)
    expect(existsSync(join(moved, 'preview.png'))).toBe(false)
  })
})

/* ---- AC-83 ------------------------------------------------------------------------------------ */

describe('toggle is remembered and moves nothing', () => {
  const geometry = (): string => {
    const s = panel().style
    return [s.left, s.top, s.maxHeight].join(' ')
  }
  const listAt = (): number => [...panel().children].indexOf($('[data-artifacts-list]', panel()))

  it('Alt+P and the toggle switch it only from inside the index', async () => {
    await makers.doc()
    await boot()
    // Closed index: Alt+P in the terminal is the CLI's.
    const terminal = $('[data-terminal-session="s1"]')
    expect(altP(terminal).defaultPrevented).toBe(false)
    await openIndex()
    expect(pv()).toBeNull()
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(toggle().getAttribute('title')).toBe('Preview (Alt+P)')
    expect(toggle().getAttribute('aria-label')).toBe('Preview (Alt+P)')
    // Open index, focus in the terminal: still not ours.
    expect(altP(terminal).defaultPrevented).toBe(false)
    await settle()
    expect(pv()).toBeNull()

    const before = geometry()
    expect(altP(search()).defaultPrevented).toBe(true)
    await settle(40)
    expect(pv()).not.toBeNull()
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(geometry()).toBe(before)
    // Beside the list: its own box, not a child that would push the list.
    expect(panel().contains(pv())).toBe(false)

    toggle().click()
    await settle(40)
    expect(pv()).toBeNull()
    expect(geometry()).toBe(before)
    // As in the mockup: a press on the toggle leaves the keyboard on the search, not on the button.
    toggle().focus()
    toggle().click()
    await settle(40)
    expect(document.activeElement).toBe(search())
    toggle().click()
    await settle(40)
  })

  it('is off until asked for, and the choice outlives a restart', async () => {
    await makers.doc()
    await boot()
    await openIndex()
    expect(pv()).toBeNull()
    await turnOn()
    env.wrapper.unmount()

    // The next run of the app: fresh modules and stores, the same machine.
    await boot()
    await openIndex()
    expect(pv()).not.toBeNull()
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    altP(search())
    await settle(40)
    env.wrapper.unmount()

    await boot()
    await openIndex()
    expect(pv()).toBeNull()
  })

  it('asks main for nothing while it is off', async () => {
    await makers.doc()
    await boot()
    await openIndex()
    hover('Release notes')
    await settle(220)
    expect(api.artifactsPreview).not.toHaveBeenCalled()
  })

  it('docks under the list when the left has no room, without moving the list or the toggle', async () => {
    await makers.doc()
    await boot()
    // The seal near the left edge: the popover is pushed to 8px.
    await openIndex(300)
    const before = panel().style.left
    const top = panel().style.top
    const listIndex = listAt()
    await turnOn()
    expect(pv()!.dataset.docked).toBe('true')
    expect(panel().contains(pv())).toBe(true)
    expect(panel().lastElementChild).toBe(pv())
    expect(listAt()).toBe(listIndex)
    expect(panel().style.left).toBe(before)
    expect(panel().style.top).toBe(top)
    expect(panel().style.minHeight).toBe('320px')
    expect(pv()!.style.height).toBe('144px')
  })

  it('docks only below 296 px of room, at most 296 wide and inside the window', () => {
    const at = (left: number, height = 800): unknown =>
      previewPlacement({ popover: { left, top: 60 }, viewportHeight: height })
    expect(at(295)).toEqual({ docked: true })
    expect(at(296)).toEqual({ docked: false, left: 8, top: 60, width: 284, height: 320 })
    expect(at(600)).toEqual({ docked: false, left: 300, top: 60, width: 296, height: 320 })
    // A short window keeps it inside.
    expect(at(600, 300)).toEqual({ docked: false, left: 300, top: 8, width: 296, height: 284 })
  })
})

/* ---- The caption ------------------------------------------------------------------------------ */

describe('the caption of a preview', () => {
  const caption = (): string => $('[data-preview-meta]', pv()!).textContent!.trim()

  it('says how old the artifact is, and that only a removed worktree opens a kept copy', async () => {
    const tree = join(dirname(repo), 'example-web-tree')
    git(repo, 'worktree', 'add', '-q', '-b', 'tree', tree)
    const gone = (await store().record({
      worktree: tree,
      via: 'open_file',
      sessionId: 's1',
      sessionName: 'Session s1',
      target: { file: file('.harnu/out/gone.md', '# Gone\n', tree) }
    }))!
    git(repo, 'worktree', 'remove', '--force', tree)
    const here = await makers.doc()
    await boot()
    await openIndex()
    await turnOn()

    expect(pvName()).toBe(here.title)
    expect(caption()).toMatch(/ ago$/)
    expect(caption()).not.toContain('kept copy')

    hover(gone.title)
    await settle(220)
    expect(pvName()).toBe(gone.title)
    expect(caption()).toMatch(/ ago · kept copy, worktree removed$/)
  })
})

/* ---- Where the preview meets the index ---------------------------------------------------------- */

describe('the preview and the index around it', () => {
  const stops = (): HTMLElement[] =>
    $$('button, input', panel()).filter((el) => !el.closest('[inert]'))
  const tab = (shiftKey = false): KeyboardEvent =>
    keyDown(document.activeElement!, { key: 'Tab', shiftKey })

  for (const [name, sealRight] of [
    ['beside the list', 1000],
    ['docked', 300]
  ] as const) {
    it(`Tab cycles around the popover with the preview ${name}, never into its art`, async () => {
      // A fenced block draws a copy button: a stop to the eye, inside art that takes no focus.
      await record({ file: file('.harnu/out/code.md', '# Code\n\n```sh\nls\n```\n') })
      await boot()
      await openIndex(sealRight)
      await turnOn()
      expect($('button', art())).toBeTruthy()

      expect(stops()).toContain(toggle())
      stops().at(-1)!.focus()
      expect(tab().defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(stops()[0])
      expect(tab(true).defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(stops().at(-1))
    })
  }

  it('reading the records again on open keeps the row and loads its preview once', async () => {
    const image = await makers.image()
    await makers.doc()
    await boot()
    await openIndex()
    await turnOn()
    await openIndex()
    api.artifactsPreview.mockClear()
    api.artifactsList.mockClear()

    await openIndex()
    expect(api.artifactsList).toHaveBeenCalled()
    expect(api.artifactsPreview).toHaveBeenCalledTimes(1)

    // Still one load for a row that stays, when the list is read once more under it.
    hover(image.title)
    await settle(220)
    api.artifactsPreview.mockClear()
    changed!({ id: 'art-00000000', reason: 'removed' })
    await settle(80)
    expect(pvName()).toBe(image.title)
    expect(art().dataset.previewArt).toBe('image')
    expect(api.artifactsPreview).not.toHaveBeenCalled()
  })

  it('a worktree removed with no event previews from its kept copy on the next open', async () => {
    const tree = join(dirname(repo), 'example-web-tree')
    git(repo, 'worktree', 'add', '-q', '-b', 'tree', tree)
    await store().record({
      worktree: tree,
      via: 'open_file',
      sessionId: 's1',
      sessionName: 'Session s1',
      target: { file: file('.harnu/out/gone.md', '# Before\n', tree) }
    })
    file('.harnu/out/gone.md', '# Edited since\n', tree)
    await boot()
    await openIndex()
    await turnOn()
    expect(art().textContent).toContain('Edited since')
    await openIndex()

    git(repo, 'worktree', 'remove', '--force', tree)
    await openIndex()
    await settle(80)
    expect($('[data-preview-meta]', pv()!).textContent).toContain('kept copy')
    expect(art().textContent).toContain('Before')
  })
})

/* ---- Nothing to draw ---------------------------------------------------------------------------- */

const artText = (): string => art().textContent!.trim()

describe('a panel with nothing to draw says so', () => {
  for (const [name, body] of [
    ['empty', ''],
    ['only white space', ' \n\n\t  \n']
  ] as const) {
    it(`a doc that is ${name} shows "No preview"`, async () => {
      const rec = await record({ file: file('.harnu/out/blank.md', body) })
      expect(await preview(rec)).toEqual({ kind: 'none' })
      await boot()
      await openIndex()
      await turnOn()
      expect(art().dataset.previewArt).toBe('none')
      expect(artText()).toContain('No preview')
    })
  }

  for (const [kind, maker] of [
    ['image', () => makers.image()],
    ['canvas', () => makers.canvas()],
    ['page', () => makers.page()]
  ] as const) {
    it(`a ${kind} picture that fails to load gives way to "No preview"`, async () => {
      const rec = await maker()
      if (kind !== 'image') {
        await savePicture(store().dir, rec.id, pictureTicket(store().dir, rec.id), PNG)
      }
      await boot()
      await openIndex()
      await turnOn()
      expect(art().dataset.previewArt).toBe(kind)

      $('img', art()).dispatchEvent(new Event('error'))
      await settle(20)
      expect(art().dataset.previewArt).toBe('none')
      expect(artText()).toContain('No preview')
      expect(art().querySelector('img')).toBeNull()
      expect(artText()).not.toContain('Still picture')
    })
  }

  it('a picture that failed does not hide the next one', async () => {
    const first = await record({ file: file('.harnu/out/a.png', PNG) })
    const second = await record({ file: file('.harnu/out/b.png', PNG) })
    await boot()
    await openIndex()
    await turnOn()
    $('img', art()).dispatchEvent(new Event('error'))
    await settle(20)
    expect(pvName()).toBe(second.title)
    hover(first.title)
    await settle(220)
    expect(art().dataset.previewArt).toBe('image')
  })
})

/* ---- Only what the panel can show --------------------------------------------------------------- */

const numbered = (n: number, line: (i: number) => string): string =>
  Array.from({ length: n }, (_, i) => line(i)).join('\n')

describe('a heavy doc is rendered by its head', () => {
  it('cuts at a line end, by characters, lines and pipes, and leaves a short doc whole', () => {
    expect(previewHead('# A\n\ntext\n')).toBe('# A\n\ntext\n')
    const long = numbered(400, (i) => `line ${i} of the file`)
    expect(long.startsWith(previewHead(long) + '\n')).toBe(true)
    expect(previewHead(long).split('\n').length).toBeLessThanOrEqual(60)
    const wide = numbered(20, () => 'x'.repeat(1000))
    expect(previewHead(wide).length).toBeLessThanOrEqual(4096)
    expect(wide.startsWith(previewHead(wide) + '\n')).toBe(true)
    // One line with no end to cut at is still cut.
    expect(previewHead('a.'.repeat(40_000)).length).toBe(4096)
    // A table of many columns is many cells on every row: the head stops at its pipes.
    const table = [`|${'a|'.repeat(60)}`, `|${'-|'.repeat(60)}`, ...Array(50).fill('b')].join('\n')
    expect(previewHead(table).split('|').length - 1).toBeLessThanOrEqual(160)
  })

  for (const [name, path] of [
    ['markdown', '.harnu/out/heavy.md'],
    ['plain text', '.harnu/out/heavy.txt']
  ] as const) {
    it(`gives the panel only the head of a ${name} doc`, async () => {
      await record({
        file: file(
          path,
          numbered(3000, (i) => `entry ${i} of the file\n`)
        )
      })
      await boot()
      await openIndex()
      await turnOn()
      expect(artText()).toContain('entry 0 of')
      expect(artText()).not.toContain('entry 500 of')
      if (name === 'markdown') {
        expect(Math.max(...rendered.map((source) => source.length))).toBeLessThanOrEqual(4096)
      }
    })
  }

  it('renders one record and revision once, however often its row is highlighted', async () => {
    const first = await record({ file: file('.harnu/out/first.md', '# First marker\n') })
    const second = await record({ file: file('.harnu/out/second.md', '# Second marker\n') })
    await boot()
    rendered.length = 0
    await openIndex()
    await turnOn()
    for (const rec of [first, second, first, second]) {
      hover(rec.title)
      await settle(220)
      expect(pvName()).toBe(rec.title)
    }
    const renders = (marker: string): number => rendered.filter((s) => s.includes(marker)).length
    expect(renders('First marker')).toBe(1)
    expect(renders('Second marker')).toBe(1)
    expect(artText()).toContain('Second marker')

    // Closing and opening the index renders nothing again.
    await openIndex()
    await openIndex()
    expect(renders('Second marker')).toBe(1)

    // A new revision is another thing to show.
    file('.harnu/out/second.md', '# Second marker, edited\n')
    await record({ file: join(repo, '.harnu/out/second.md') })
    changed!({ id: second.id, reason: 'recorded' })
    await settle(220)
    expect(artText()).toContain('edited')
    expect(renders('edited')).toBe(1)
  })
})

/* ---- Pictures a doc asks for -------------------------------------------------------------------- */

describe('a picture a doc asks for and does not get', () => {
  const show = async (markdown: string): Promise<void> => {
    await record({ file: file('.harnu/out/pics.md', markdown) })
    await boot()
    await openIndex()
    await turnOn()
  }

  it('leaves its alternative text for a remote one, and nothing without one', async () => {
    await show(
      'a ![Diagram](https://example.com/a.png) b ![](https://example.com/b.png) c ![Far](//example.com/c.png) d\n'
    )
    expect(art().querySelector('img')).toBeNull()
    expect(artText()).toBe('a Diagram b  c Far d')
  })

  it('leaves its alternative text for a file that is not there', async () => {
    await show('a ![Chart](missing.png) b ![](gone.png) c\n')
    await settle(60)
    expect(art().querySelector('img')).toBeNull()
    expect(artText()).toBe('a Chart b  c')
  })

  it('keeps a file that is there, and gives way to the text when it cannot be decoded', async () => {
    await record({ file: file('.harnu/out/pics.md', 'a ![Chart](chart.png) b\n') })
    await boot()
    api.markdownRead.mockResolvedValue({ ok: true, kind: 'image', content: PNG_URL })
    await openIndex()
    await turnOn()
    await settle(60)
    const img = $('img', art())
    expect(img.getAttribute('src')).toBe(PNG_URL)
    img.dispatchEvent(new Event('error'))
    expect(art().querySelector('img')).toBeNull()
    expect(artText()).toBe('a Chart b')
  })

  it('the viewer keeps its own behaviour', async () => {
    const { mount } = await import('@vue/test-utils')
    const { i18n } = await import('../src/renderer/src/i18n')
    const MarkdownRenderer = (await import('../src/renderer/src/components/MarkdownRenderer.vue'))
      .default
    const viewer = mount(MarkdownRenderer, {
      props: { source: '![Diagram](https://example.com/a.png)' },
      global: { plugins: [i18n] }
    })
    expect(viewer.find('img').attributes('src')).toBe('https://example.com/a.png')
    viewer.unmount()
  })
})

/* ---- What each kind draws, to the last part ----------------------------------------------------- */

describe('the parts of a preview', () => {
  it('a plain text doc is shown as written, not rendered', async () => {
    await record({ file: file('.harnu/out/log.txt', '# not a heading\n**nor bold**\n') })
    await boot()
    await openIndex()
    await turnOn()
    expect($('pre', art()).textContent).toContain('# not a heading\n**nor bold**')
    expect(art().querySelector('h1, strong')).toBeNull()
  })

  it('a walk counts what is done, ticks it and fills the bar', async () => {
    const walks = createWalkStore(repo)
    const made = await walks.createWalk(SCRIPT, { sessionId: 's1' })
    await walks.updateRun(made.walkId, made.runId, (run) => startRun(run))
    await walks.updateRun(made.walkId, made.runId, (run: Run) => done(run, 0))
    await record({ walkId: made.walkId, title: SCRIPT.title })
    await boot()
    await openIndex()
    await turnOn()

    expect(artText()).toContain('1 of 2')
    const checks = $$('.items-center.gap-1\\.5', art())
    expect(checks.map((c) => !!c.querySelector('svg'))).toEqual([true, false])
    expect($<HTMLElement>('.bg-accent', art()).style.width).toBe('50%')
  })
})

/* ---- The wiring of a still picture -------------------------------------------------------------- */

describe('the still picture of a page is wired to the app', () => {
  it('the view host and the browser service capture a page that finished loading', async () => {
    const browser = await import('../src/main/browser/browser-service')
    native.views.length = 0
    browser.bindBrowserWindow(() => native.win as never)
    const rec = await makers.page()
    stops.push(
      startArtifactPreviews({
        bridge: { dispatch: async () => ({}) } as never,
        pages: browser.previewPages,
        settleMs: 0,
        retryMs: 5
      })
    )
    await made()
    expect(existsSync(picture(rec.id))).toBe(false)

    const opened = await browser.openPageFromOperator({
      folder: repo,
      file: join(repo, rec.source!.path)
    })
    expect(opened).toMatchObject({ ok: true })
    const page = native.views[0].webContents
    const shot = { data: PNG.toString('base64') }
    page.debugger.sendCommand = async () => shot
    Object.assign(page, {
      capturePage: async () => ({
        isEmpty: () => false,
        getSize: () => ({ width: 100, height: 100 }),
        toPNG: () => PNG
      })
    })
    expect(browser.previewPages.showing()).toEqual([
      expect.objectContaining({ folder: repo, file: join(repo, rec.source!.path) })
    ])
    page.emit('did-stop-loading')
    await made()
    expect(readFileSync(picture(rec.id))).toEqual(PNG)
  })

  it('the app starts the maker over the real bridge and browser', () => {
    // `index.ts` cannot be imported here (it boots the app), so the call is read from its text.
    const main = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
    expect(main).toContain(
      'startArtifactPreviews({ bridge: cmdBridge.bridge, pages: previewPages })'
    )
  })

  it('the preload asks main for a preview over its channel', async () => {
    const before = (window as unknown as { api?: unknown }).api
    invoked.length = 0
    vi.resetModules()
    await import('../src/preload/index')
    const real = (window as unknown as { api: typeof import('../src/preload').api }).api
    await real.artifactsPreview({ id: 'art-0a1b2c3d', folder: repo })
    ;(window as unknown as { api?: unknown }).api = before
    expect(invoked).toEqual([['artifacts:preview', { id: 'art-0a1b2c3d', folder: repo }]])
  })
})

/* ---- A picture and its recording ---------------------------------------------------------------- */

describe('a recording from a stored file', () => {
  it('deletes the old picture', async () => {
    const rec = await makers.canvas()
    await savePicture(store().dir, rec.id, pictureTicket(store().dir, rec.id), PNG)
    expect(existsSync(picture(rec.id))).toBe(true)
    await record({ file: join(store().dir, rec.snapshot!) })
    expect((await store().read()).find((r) => r.id === rec.id)!.rev).toBe(2)
    expect(existsSync(picture(rec.id))).toBe(false)
  })
})
