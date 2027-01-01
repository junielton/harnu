// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'

const seen = vi.hoisted(() => ({
  toasts: [] as { kind: string; title: string }[],
  calls: [] as unknown[][],
  held: false
}))
const note =
  (name: string) =>
  (...args: unknown[]) =>
    void seen.calls.push([name, ...args])

vi.mock('../src/renderer/src/stores/ui', () => ({
  useUiStore: () => ({
    pushToast: (toast: { kind: string; title: string }) => seen.toasts.push(toast),
    openPrStack: note('openPrStack')
  })
}))
vi.mock('../src/renderer/src/stores/roadmap', () => ({
  useRoadmapStore: () => ({ openCard: note('openCard') })
}))
vi.mock('../src/renderer/src/stores/pr-stack', () => ({
  usePrStackStore: () => ({
    holdsOpenPr: () => seen.held,
    focusPr: note('focusPr')
  })
}))
vi.mock('../src/renderer/src/stores/sessions', () => ({
  useSessionsStore: () => ({
    findFolderByPath: () => undefined,
    aliasFromBranchPaths: new Set<string>()
  })
}))
vi.mock('../src/renderer/src/stores/helpers', () => ({
  useHelpersStore: () => ({
    addMarkdownHelper: note('markdown'),
    addCanvasHelper: note('canvas'),
    addBrowserHelper: note('browser')
  })
}))

import { openBoardLink, typedLink } from '../src/renderer/src/lib/canvas-link'

/** Canvas links S-3: what a press on a link does with the main process's answer. */
const BOARD = { path: '/work/example-web/.harnu/out/canvas/board.harnucanvas.json' }
const board = { ...BOARD, folder: '/work/example-web' }

let answer: Record<string, unknown>

beforeEach(() => {
  seen.toasts.length = 0
  seen.calls.length = 0
  seen.held = false
  Object.assign(window, {
    api: {
      canvasLinks: async (path: string, links: unknown, pane?: string) => {
        seen.calls.push(['canvasLinks', path, links, pane])
        return { repo: 'example-org/example-web', links: [answer] }
      },
      shellOpenExternal: async (url: string) => void seen.calls.push(['external', url]),
      browserOpen: async () => ({ ok: true, paneId: 'p1' })
    }
  })
})

const press = async (kind: string, ref: string, found: Record<string, unknown>): Promise<void> => {
  answer = { kind, ref, ...found }
  await openBoardLink({ kind: kind as 'card', ref }, board)
}
/** What it did, but for asking. */
const did = (): unknown[][] => seen.calls.filter((c) => c[0] !== 'canvasLinks')

describe('opening a link', () => {
  it('asks the main process with the board’s path and the reference, and nothing else', async () => {
    await press('file', 'docs/plan.md', { status: 'missing' })
    // The pane's folder goes along to be compared, never to be opened from.
    expect(seen.calls[0]).toEqual([
      'canvasLinks',
      board.path,
      [{ kind: 'file', ref: 'docs/plan.md' }],
      board.folder
    ])
  })

  it('a pull request the stack holds as open is shown there, marked; any other on GitHub', async () => {
    const url = 'https://github.com/example-org/example-web/pull/743'
    await press('pr', '743', { status: 'ok', url })
    expect(did()).toEqual([['external', url]])
    seen.calls.length = 0
    seen.held = true
    await press('pr', '743', { status: 'ok', url })
    expect(did()).toEqual([
      ['focusPr', 743, board.folder],
      ['openPrStack', board.folder, 'example-web']
    ])
  })

  it('a card, a file, a board and a page each open where they live', async () => {
    await press('card', 'T102', { status: 'ok', slug: 'search-box' })
    await press('file', 'docs/plan.md', { status: 'ok', path: '/real/docs/plan.md' })
    await press('file', 'b', { status: 'ok', path: '/real/flow.harnucanvas.json' })
    await press('url', 'https://example.com', { status: 'ok', url: 'https://example.com/' })
    expect(did()).toEqual([
      ['openCard', board.folder, 'search-box', 'T102', { justFound: true }],
      ['markdown', board.folder, '/real/docs/plan.md', board.folder],
      ['canvas', board.folder, '/real/flow.harnucanvas.json', board.folder],
      [
        'browser',
        board.folder,
        {
          paneId: 'p1',
          name: '',
          url: 'https://example.com/',
          openedBy: 'operator',
          partition: 'operator',
          ownerSessionId: null
        }
      ]
    ])
    expect(seen.toasts).toEqual([])
  })

  it('a board of another project opens neither the pane’s roadmap nor its stack', async () => {
    await press('card', 'T102', { status: 'ok', slug: 'search-box', elsewhere: true })
    expect(did()).toEqual([])
    expect(seen.toasts).toEqual([{ kind: 'warning', title: 'That card is in another project.' }])
    seen.toasts.length = 0
    seen.held = true
    const url = 'https://github.com/example-org/web-api/pull/743'
    await press('pr', '743', { status: 'ok', url, elsewhere: true })
    expect(did()).toEqual([['external', url]])
    expect(seen.toasts).toEqual([])
  })

  it('what cannot be opened says why and does nothing', async () => {
    const cases: [string, string, string, string][] = [
      ['url', 'x', 'bad', "This link can't be opened."],
      ['file', 'docs/gone.md', 'missing', 'gone.md does not exist any more.'],
      ['card', 'T999', 'missing', 'T999 is not on the board any more.'],
      ['card', 'T55', 'archived', 'T55 is not on the board any more.'],
      ['pr', '7', 'no-repo', 'This project has no GitHub repository.'],
      ['file', 'docs/away.md', 'outside', 'This file is outside the project.']
    ]
    for (const [kind, ref, status, says] of cases) {
      seen.toasts.length = 0
      await press(kind, ref, { status })
      expect(seen.toasts).toEqual([{ kind: 'warning', title: says }])
    }
    expect(did()).toEqual([])
  })
})

describe('what is typed in the popover’s field', () => {
  const repo = 'example-org/example-web'
  it('# and digits, or a pull request address of this project, is a pull request', () => {
    expect(typedLink(' #743 ', repo)).toEqual({ kind: 'pr', ref: '743' })
    expect(typedLink('https://github.com/Example-Org/example-web/pull/12/files', repo)).toEqual({
      kind: 'pr',
      ref: '12'
    })
  })

  it('another http or https address is a page', () => {
    const other = 'https://github.com/example-org/api-gateway/pull/12'
    expect(typedLink(other, repo)).toEqual({ kind: 'url', ref: other })
    expect(typedLink('http://localhost:5173/a', null)).toEqual({
      kind: 'url',
      ref: 'http://localhost:5173/a'
    })
  })

  it('an address that cannot be a link offers nothing; anything else is a search', () => {
    expect(typedLink('https://user:secret@example.com', repo)).toBeNull()
    expect(typedLink('https://', repo)).toBeNull()
    expect(typedLink('', repo)).toBeNull()
    expect(typedLink('plan docs', repo)).toBe('search')
    expect(typedLink('#74a', repo)).toBe('search')
  })
})
