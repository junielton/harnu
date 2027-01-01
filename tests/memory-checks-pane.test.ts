// @vitest-environment jsdom
/**
 * Memory safe store S-10 (spec docs/specs/2026-12-29-memory-safe-store/spec.md, AC-20 and AC-21):
 * the checks line of the "review" tab. The mounted pane is wired to the real IPC handlers, over an
 * invented memory in a real git repository under a tmp dir and a fake home; what an agent is then
 * given is asked of the real `memory_read` and `memory_query` handlers.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const h = vi.hoisted(() => ({
  userDataDir: '',
  repo: '',
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>(),
  /** What main pushed to the window. */
  sent: [] as string[],
  listeners: new Map<string, ((payload?: unknown) => void)[]>(),
  /** While set, `git --version` fails as on a computer without git. */
  noGit: false
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      const send = (channel: string, payload?: unknown): void => {
        h.sent.push(channel)
        h.listeners.get(channel)?.forEach((cb) => cb(payload))
      }
      return [{ webContents: { send } }]
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args: unknown) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('node-pty', () => ({ spawn: (): unknown => ({}) }))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [{ path: h.repo }] })
}))
vi.mock('../src/main/spawn-runner', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/spawn-runner')>()
  return {
    ...real,
    runFile: (file: string, args: string[], opts: object) => {
      if (!h.noGit || file !== 'git') return real.runFile(file, args, opts)
      return Promise.reject(Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }))
    }
  }
})

import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { useHelpersStore } from '@renderer/stores/helpers'
import { useUiStore } from '@renderer/stores/ui'
import { registerMemoryReadHandlers } from '../src/main/memory-ipc'
import { memoryChecks } from '../src/main/memory-checks'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { renderEntryMeta, type EntryMeta } from '../src/main/mcp/memory-entries'
import { renderTypedPage } from '../src/main/mcp/memory-pages-core'
import { memoryDirFor, renderProvenance } from '../src/main/mcp/memory-core'
import { noteMemoryWrite } from '../src/main/mcp/memory-write-note'
import { globalRoot } from '../src/main/mcp/memory-global-store'
import MemoryChecksLine from '../src/renderer/src/components/MemoryChecksLine.vue'
import { mkRealTmp } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const WHEN = '2027-01-20T12:00:00Z'
const GONE = 'e-aaaaaaaa'
const CLASH_A = 'e-bbbbbbbb'
const CLASH_B = 'e-cccccccc'
const FINE = 'e-dddddddd'
const GOTCHA = 'e-eeeeeeee'

const dirs: string[] = []
let repo: string
let memoryDir: string
let wrappers: VueWrapper[] = []
let api: Record<string, unknown>

beforeAll(() => {
  h.userDataDir = mkRealTmp('checks-pane-ud-')
  dirs.push(h.userDataDir)
  registerMemoryReadHandlers()
})
afterAll(async () => {
  await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true })))
})

// ---- Fixtures ----------------------------------------------------------------

function git(...args: string[]): void {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith('GIT_') || name.startsWith('GIT_CONFIG')
    )
  )
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, env: { ...env, GIT_AUTHOR_DATE: WHEN, GIT_COMMITTER_DATE: WHEN }, stdio: 'ignore' }
  )
}

async function file(rel: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true })
  await fs.writeFile(path.join(repo, rel), content)
}

interface Seed {
  id: string
  title: string
  meta?: Partial<EntryMeta>
}
const block = ({ id, title, meta }: Seed): string =>
  `## ${title}\n\nBecause it holds.\n\n` +
  `${renderEntryMeta({ validFrom: '2027-01-01', ...meta, id })}\n` +
  `${renderProvenance({ author: 'agent', at: '2027-01-01' })}\n`

const decisionsPage = (...seeds: Seed[]): Promise<void> =>
  file(
    '.harnu/memory/decisions.md',
    `# Decisions\n> one per entry\n\n${seeds.map(block).join('\n')}`
  )

const gotcha = (id: string, meta: Record<string, unknown>): Promise<void> =>
  file(
    '.harnu/memory/pages/gotcha-late.md',
    renderTypedPage(
      {
        id,
        kind: 'gotcha',
        title: 'The widget loads late',
        valid_from: '2027-01-01',
        author: 'agent',
        evidence: [],
        ...meta
      },
      'Wait for the widget.\n'
    )
  )

const SEEDS = {
  gone: {
    id: GONE,
    title: 'Widgets keep the old loader',
    meta: { watches: ['src/old.ts'] }
  },
  clashA: {
    id: CLASH_A,
    title: 'Widgets sit on the left',
    meta: { validFrom: '2027-01-02', watches: ['widgets'] }
  },
  clashB: {
    id: CLASH_B,
    title: 'Panels open on the right',
    meta: { validFrom: '2027-01-03', watches: ['widgets'], contradicts: CLASH_A }
  },
  fine: { id: FINE, title: 'Widget names are short', meta: { watches: ['src/a.ts'] } }
}

/** A repository where `src/old.ts` was deleted. */
async function initRepo(): Promise<void> {
  git('init', '-q', '-b', 'main')
  await file('.gitignore', '.harnu/\n')
  await file('src/a.ts', 'export const a = 1\n')
  await file('src/old.ts', 'export const old = 1\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  git('rm', '-q', 'src/old.ts')
  git('commit', '-q', '-m', 'drop')
}

/** Three entries that need a look: a clash of two, and one that names gone code. */
async function flagged(): Promise<void> {
  await decisionsPage(SEEDS.gone, SEEDS.clashA, SEEDS.clashB, SEEDS.fine)
}

// ---- The pane, wired to main --------------------------------------------------

const invoke = async (channel: string, args: unknown): Promise<unknown> =>
  structuredClone(await h.handlers.get(channel)!({}, args))

const subscribe =
  (channel: string) =>
  (cb: (payload?: unknown) => void): (() => void) => {
    const list = h.listeners.get(channel) ?? []
    h.listeners.set(channel, list)
    list.push(cb)
    return () => void list.splice(list.indexOf(cb), 1)
  }

beforeEach(async () => {
  setActivePinia(createPinia())
  localStorage.clear()
  i18n.global.locale.value = 'en'
  h.noGit = false
  h.sent = []
  h.listeners.clear()
  repo = mkRealTmp('checks-pane-repo-')
  dirs.push(repo)
  h.repo = repo
  memoryDir = memoryDirFor(repo)
  await initRepo()
  api = {
    memoryRead: vi.fn((folder: string) => invoke('memory:read', { folder })),
    memoryChecks: vi.fn((folder: string) => invoke('memory:checks:list', { folder })),
    memoryChecksDismiss: vi.fn((folder: string, flag: unknown) =>
      invoke('memory:checks:dismiss', { folder, flag })
    ),
    onMemoryChecksChanged: subscribe('memory:checks:changed'),
    markdownRead: vi.fn(async (at: string) => {
      const content = await fs.readFile(at, 'utf8').catch(() => null)
      return content === null ? { ok: false, code: 'not-found' } : { ok: true, content }
    }),
    memoryProposals: vi.fn(async () => ({ ok: true, data: { parked: [], applied: [] } })),
    memoryGlobalList: vi.fn(async () => ({ ok: true, data: { pending: [], accepted: [] } })),
    memoryConsolidationView: vi.fn(async () => ({ ok: false, code: 'outside-roots' })),
    memoryImport: vi.fn(async () => ({ ok: true, checkout: repo, state: { phase: 'idle' } })),
    onMemoryImportChanged: vi.fn(() => () => undefined),
    foldersLoad: vi.fn(async () => []),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] }))
  }
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(() => {
  wrappers.forEach((w) => w.unmount())
  wrappers = []
  document.body.innerHTML = ''
})

/** Git and the files answer in their own time. */
async function until(done: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000
  while (!done()) {
    if (Date.now() > end) throw new Error(`never: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
    await flushPromises()
  }
  await flushPromises()
}

async function pane(folder = repo): Promise<VueWrapper> {
  const wrapper = mount(MemoryPane, {
    props: { pane: { id: 'h1', type: 'memory', folder }, worktreePath: folder } as never,
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

const tabs = (w: VueWrapper): ReturnType<VueWrapper['findAll']> => w.findAll('[role="tab"]')
const count = (w: VueWrapper): string => {
  const n = tabs(w)[4].find('[data-testid="memory-review-count"]')
  return n.exists() ? n.text() : ''
}
const line = (w: VueWrapper): ReturnType<VueWrapper['find']> =>
  w.find('[data-testid="memory-checks-line"]')
const head = (w: VueWrapper): ReturnType<VueWrapper['find']> => w.find('[data-act="checks"]')
const checkRows = (w: VueWrapper): ReturnType<VueWrapper['findAll']> => w.findAll('[data-check]')
const rowOfKind = (w: VueWrapper, kind: string): ReturnType<VueWrapper['find']> =>
  w.find(`[data-check-kind="${kind}"]`)
const settled = (w: VueWrapper): Promise<void> =>
  until(
    () => line(w).exists() && !line(w).text().includes(en.memoryPane.checks.checking),
    'the checks answer'
  )

async function review(folder = repo): Promise<VueWrapper> {
  const w = await pane(folder)
  await tabs(w)[4].trigger('click')
  await settled(w)
  return w
}

async function openList(w: VueWrapper): Promise<void> {
  await head(w).trigger('click')
  await flushPromises()
}

const dismiss = async (w: VueWrapper, kind: string): Promise<void> => {
  await rowOfKind(w, kind).find('[data-act="dismiss"]').trigger('click')
  await flushPromises()
}

// ---- What an agent is given ---------------------------------------------------

const handler = (op: string): NonNullable<(typeof WIRED_TOOLS)[number]['handler']> =>
  WIRED_TOOLS.find((t) => t.op === op)!.handler!

async function call(op: string, args: Record<string, unknown>): Promise<unknown> {
  const res: CallToolResult = await handler(op)({ folder: repo, ...args }, {
    folder: repo,
    folders: [],
    denyFolders: [],
    bridge: undefined
  } as never)
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text content')
  return JSON.parse(first.text)
}

interface Flag {
  entryId: string
  kind: string
}
const readFlags = async (): Promise<string[]> => {
  // The read waits only 150 ms for the checks: have them answer first.
  await memoryChecks(memoryDir, repo)
  const answer = (await call('memory_read', { page: 'decisions' })) as { flags?: Flag[] }
  return (answer.flags ?? []).map((f) => `${f.kind} ${f.entryId}`).sort()
}
const queryFlags = async (query: string): Promise<string[]> => {
  await memoryChecks(memoryDir, repo)
  const answer = (await call('memory_query', { query })) as { matches: { flags?: Flag[] }[] }
  return answer.matches.flatMap((m) => m.flags ?? []).map((f) => `${f.kind} ${f.entryId}`)
}

// ---- The tests ----------------------------------------------------------------

describe('the checks line', () => {
  it('dismiss reaches agents too', async () => {
    await flagged()
    const all = [`clash ${CLASH_A}`, `clash ${CLASH_B}`, `code-gone ${GONE}`]
    expect(await readFlags()).toEqual(all)
    expect(await queryFlags('old loader')).toContain(`code-gone ${GONE}`)
    expect(await queryFlags('sit on the left')).toContain(`clash ${CLASH_A}`)

    const w = await review()
    await openList(w)
    expect(checkRows(w)).toHaveLength(2)

    await dismiss(w, 'code-gone')
    await until(() => checkRows(w).length === 1, 'the row left')
    expect(await readFlags()).toEqual([`clash ${CLASH_A}`, `clash ${CLASH_B}`])
    expect(await queryFlags('old loader')).toEqual([])

    await dismiss(w, 'clash')
    await until(() => checkRows(w).length === 0, 'the last row left')
    // One judgement about two entries: both sides go, and the line says nothing is left.
    await until(() => line(w).text() === en.memoryPane.checks.none, 'the line says none')
    expect(await readFlags()).toEqual([])
    expect(await queryFlags('sit on the left')).toEqual([])

    // A new detail of the same entry shows again, in the pane and to an agent.
    git('mv', 'src/a.ts', 'src/b.ts')
    git('commit', '-q', '-m', 'move')
    await decisionsPage(
      { ...SEEDS.gone, meta: { watches: ['src/a.ts'] } },
      SEEDS.clashA,
      SEEDS.clashB,
      SEEDS.fine
    )
    noteMemoryWrite(memoryDir)
    await until(() => head(w).exists(), 'the new detail shows in the open pane')
    expect(await readFlags()).toContain(`code-gone ${GONE}`)
  })

  it('counts entries, not flags, on the line and on the tab', async () => {
    await flagged()
    const w = await review()
    // A clash of two and one gone path: three entries, two rows.
    expect(head(w).text()).toBe('3 entries need a look')
    expect(count(w)).toBe('3')
    await openList(w)
    expect(checkRows(w)).toHaveLength(2)
    expect(w.text()).toContain(en.memoryPane.checks.fixHint)

    const clash = rowOfKind(w, 'clash')
    expect(clash.text()).toContain(en.memoryPane.checks.title.clash)
    expect(clash.text()).toContain(en.memoryPane.checks.chip.clash)
    expect(clash.text()).toMatch(/Older:\s*Widgets sit on the left/)
    expect(clash.text()).toMatch(/Newer:\s*Panels open on the right/)

    const goneRow = rowOfKind(w, 'code-gone')
    expect(goneRow.text()).toContain(en.memoryPane.checks.title['code-gone'])
    expect(goneRow.text()).toContain('Widgets keep the old loader')
    expect(goneRow.text()).toContain('src/old.ts')
    expect(goneRow.find('[data-act="dismiss"]').attributes('title')).toBe(
      en.memoryPane.checks.dismissHint
    )
  })

  it('names the new path of a rename, the date of an expiry, and the entry of a typed page', async () => {
    git('mv', 'src/a.ts', 'src/b.ts')
    git('commit', '-q', '-m', 'move')
    await decisionsPage(
      { id: FINE, title: 'Widget names are short', meta: { watches: ['src/a.ts'] } },
      { id: GONE, title: 'Ship it this week', meta: { expires: '2027-02-01' } }
    )
    await gotcha(GOTCHA, { expires: '2027-02-01' })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2027, 2, 15, 12))
    try {
      const w = await review()
      await openList(w)
      expect(rowOfKind(w, 'code-gone').text()).toContain('Moved to src/b.ts')
      expect(w.text()).toContain('Expired on 2027-02-01')
      expect(w.text()).toContain('The widget loads late')
      expect(head(w).text()).toBe('3 entries need a look')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a title as text, never as markup', async () => {
    await decisionsPage({
      id: GONE,
      title: '<img src=x onerror=alert(1)> **old** loader',
      meta: { watches: ['src/old.ts'] }
    })
    const w = await review()
    await openList(w)
    const name = rowOfKind(w, 'code-gone').find('[data-act="entry"]')
    expect(name.text()).toBe('<img src=x onerror=alert(1)> **old** loader')
    expect(name.attributes('title')).toBe(name.text())
    expect(line(w).element.querySelector('img')).toBeNull()
  })

  it('says none, without a head to press', async () => {
    await decisionsPage(SEEDS.fine)
    const w = await review()
    expect(line(w).text()).toBe(en.memoryPane.checks.none)
    expect(head(w).exists()).toBe(false)
    expect(count(w)).toBe('')
    expect(w.text()).not.toContain(en.memoryPane.checks.noGit)
  })

  it('keeps one line of the same height while it checks, with none and with many', async () => {
    await flagged()
    let answer!: () => void
    const held = new Promise<void>((resolve) => (answer = resolve))
    const real = api.memoryChecks as (folder: string) => Promise<unknown>
    api.memoryChecks = vi.fn(async (folder: string) => {
      await held
      return real(folder)
    })
    const w = await pane()
    await tabs(w)[4].trigger('click')
    const first = (): string => (line(w).element.firstElementChild as HTMLElement).style.height
    expect(line(w).text()).toBe(en.memoryPane.checks.checking)
    expect(first()).toBe('24px')
    answer()
    await settled(w)
    expect(head(w).exists()).toBe(true)
    expect(first()).toBe('24px')
  })

  it('says that it failed, and tries again', async () => {
    await flagged()
    const real = api.memoryChecks
    api.memoryChecks = vi.fn(async () => Promise.reject(new Error('no')))
    const w = await review()
    expect(line(w).text()).toContain(en.memoryPane.checks.failed)
    expect((line(w).element.firstElementChild as HTMLElement).style.height).toBe('24px')
    api.memoryChecks = real
    await w.find('[data-act="checks-retry"]').trigger('click')
    await until(() => head(w).exists(), 'the retry answered')
  })

  it('says on a second line that missing code is not checked without git', async () => {
    await flagged()
    h.noGit = true
    const w = await review()
    expect(line(w).text()).toContain(en.memoryPane.checks.noGit)
    const second = w.find('[data-testid="memory-checks-nogit"]')
    expect(second.attributes('title')).toBe(en.memoryPane.checks.noGit)
    expect((second.element as HTMLElement).style.height).toBe('24px')
    // The other rules still run.
    expect(head(w).text()).toBe('2 entries need a look')
  })

  it('says nothing about git in a folder that is no repository', async () => {
    await fs.rm(path.join(repo, '.git'), { recursive: true, force: true })
    await flagged()
    const w = await review()
    expect(w.find('[data-testid="memory-checks-nogit"]').exists()).toBe(false)
    expect(head(w).text()).toBe('2 entries need a look')
  })
})

describe('Open', () => {
  it('goes to the decision in its tab', async () => {
    await flagged()
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element): void {
      scrolled.push(this.textContent ?? '')
    }
    const w = await review()
    await openList(w)
    await rowOfKind(w, 'code-gone').find('[data-act="open"]').trigger('click')
    await until(() => scrolled.length > 0, 'the entry is scrolled to')
    expect(tabs(w)[1].attributes('aria-selected')).toBe('true')
    expect(scrolled[0]).toBe('Widgets keep the old loader')
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })

  it('opens a typed page', async () => {
    await gotcha(GOTCHA, { watches: ['src/old.ts'] })
    const w = await review()
    await openList(w)
    const helpers = useHelpersStore()
    const opened = vi.spyOn(helpers, 'addMarkdownHelper')
    await rowOfKind(w, 'code-gone').find('[data-act="open"]').trigger('click')
    await until(() => opened.mock.calls.length > 0, 'the page opens')
    expect(opened.mock.calls[0][1]).toBe(path.join(memoryDir, 'pages', 'gotcha-late.md'))
  })

  it('says so when the entry is gone', async () => {
    await flagged()
    const w = await review()
    await openList(w)
    await decisionsPage(SEEDS.fine)
    await rowOfKind(w, 'code-gone').find('[data-act="open"]').trigger('click')
    await until(() => w.text().includes(en.memoryPane.checks.entryGone), 'the line says it is gone')
    expect(tabs(w)[4].attributes('aria-selected')).toBe('true')
    // And the list is read again.
    await until(() => !head(w).exists(), 'the gone rows leave')
  })
})

describe('Dismiss', () => {
  it('takes the row away at once and brings it back with the reason when the write fails', async () => {
    await flagged()
    let fail!: () => void
    api.memoryChecksDismiss = vi.fn(
      () => new Promise((_, reject) => (fail = () => reject(new Error('disk'))))
    )
    const w = await review()
    await openList(w)
    await dismiss(w, 'code-gone')
    expect(rowOfKind(w, 'code-gone').exists()).toBe(false)
    expect(head(w).text()).toBe('2 entries need a look')
    expect(count(w)).toBe('2')
    fail()
    await until(() => rowOfKind(w, 'code-gone').exists(), 'the row is back')
    const said = rowOfKind(w, 'code-gone').find('[role="alert"]')
    expect(said.text()).toBe(en.memoryPane.checks.dismissFailed)
    expect(count(w)).toBe('3')
    expect(document.activeElement).toBe(rowOfKind(w, 'code-gone').element)
  })

  it('dismisses one for two fast presses', async () => {
    await flagged()
    const w = await review()
    await openList(w)
    const sent = api.memoryChecksDismiss as ReturnType<typeof vi.fn>
    const first = checkRows(w)[0].find('[data-act="dismiss"]').element as HTMLElement
    first.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flushPromises()
    // The row below has moved up under the pointer: the second click of the pair lands on it.
    const second = checkRows(w)[0].find('[data-act="dismiss"]').element as HTMLElement
    second.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
    await flushPromises()
    expect(sent).toHaveBeenCalledTimes(1)
    // A held key repeats: it is not a press either.
    const key = new KeyboardEvent('keydown', {
      key: 'Enter',
      repeat: true,
      bubbles: true,
      cancelable: true
    })
    second.dispatchEvent(key)
    expect(key.defaultPrevented).toBe(true)
  })

  it('gives the focus to the next row, then to the head', async () => {
    await flagged()
    await decisionsPage(SEEDS.gone, SEEDS.clashA, SEEDS.clashB, {
      id: FINE,
      title: 'Widgets load once',
      meta: { watches: ['src/old.ts'] }
    })
    const w = await review()
    await openList(w)
    expect(checkRows(w)).toHaveLength(3)
    const second = checkRows(w)[1].element
    await checkRows(w)[0].find('[data-act="dismiss"]').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(second)
    // The last row has none below it.
    await checkRows(w)[1].find('[data-act="dismiss"]').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(head(w).element)
  })
})

describe('when the checks are asked', () => {
  const asked = (): number => (api.memoryChecks as ReturnType<typeof vi.fn>).mock.calls.length

  it('asks again when the memory changes, and never on a timer', async () => {
    await decisionsPage(SEEDS.fine)
    const timers = vi.spyOn(globalThis, 'setInterval')
    const w = await review()
    const before = asked()
    noteMemoryWrite(memoryDir)
    await until(() => asked() > before, 'asked again')
    expect(h.sent).toContain('memory:checks:changed')
    expect(timers).not.toHaveBeenCalled()
    timers.mockRestore()
    w.unmount()
    wrappers = []
    const after = asked()
    noteMemoryWrite(memoryDir)
    await flushPromises()
    expect(asked()).toBe(after)
  })

  it('drops an answer for another folder, and one that comes after the pane closed', async () => {
    await flagged()
    const other = mkRealTmp('checks-pane-other-')
    dirs.push(other)
    let late!: (value: unknown) => void
    const real = api.memoryChecks as (folder: string) => Promise<unknown>
    api.memoryChecks = vi.fn((folder: string) =>
      folder === repo
        ? new Promise((resolve) => (late = resolve))
        : Promise.resolve({
            ok: true,
            data: { rows: [], gitMissing: false }
          })
    )
    const w = await pane()
    await tabs(w)[4].trigger('click')
    await w.setProps({ pane: { id: 'h1', type: 'memory', folder: other } } as never)
    late(await real(repo))
    await settled(w)
    expect(line(w).text()).toBe(en.memoryPane.checks.none)
    expect(count(w)).toBe('')

    const second = await pane()
    second.unmount()
    late(await real(repo))
    await flushPromises()
    expect(useUiStore().toasts).toHaveLength(0)
  })
})

describe('the doors', () => {
  it('refuses a folder nobody pinned and a flag that is not one', async () => {
    const outside = mkRealTmp('checks-pane-outside-')
    dirs.push(outside)
    expect(await invoke('memory:checks:list', { folder: outside })).toMatchObject({ ok: false })
    const flag = { entryId: GONE, kind: 'code-gone', detail: 'x' }
    expect(await invoke('memory:checks:dismiss', { folder: outside, flag })).toMatchObject({
      ok: false
    })
    for (const bad of [
      null,
      { ...flag, entryId: '../x' },
      { ...flag, kind: 'other' },
      { ...flag, detail: 'x'.repeat(5000) },
      { ...flag, other: 3 }
    ]) {
      expect(
        await invoke('memory:checks:dismiss', { folder: repo, flag: bad }),
        JSON.stringify(bad)?.slice(0, 60)
      ).toMatchObject({ ok: false })
    }
    await expect(fs.stat(path.join(memoryDir, 'checks-dismissed.json'))).rejects.toThrow()
  })
})

// ---- Delta 1 ------------------------------------------------------------------

/** A value main answers only when it is let through. */
function held<T>(real: () => Promise<T>): { answer: Promise<T>; release: () => void } {
  let release!: () => void
  const answer = new Promise<void>((resolve) => (release = resolve)).then(real)
  return { answer, release }
}

const asks = (): number => (api.memoryChecks as ReturnType<typeof vi.fn>).mock.calls.length
/** Long enough for a call that was going to be made. */
const quiet = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 100))
  await flushPromises()
}

describe('what a row says', () => {
  const LONG = `src/${'a-very-long-folder-name/'.repeat(8)}F.ts`
  const FROM = 'app/users/[id]/page.tsx'
  const TO = 'app/members/[id]/page.tsx'

  /** Commits `paths`, then lets `change` move or remove them. */
  async function history(paths: string[], change: () => Promise<void>): Promise<void> {
    for (const p of paths) await file(p, `export const at = ${JSON.stringify(p)}\n`)
    git('add', '-A')
    git('commit', '-q', '-m', 'add')
    await change()
    git('commit', '-q', '-m', 'change')
  }
  const move = async (from: string, to: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(repo, to)), { recursive: true })
    git('mv', from, to)
  }
  const whole = (row: ReturnType<VueWrapper['find']>, text: string): void => {
    expect(row.text()).toContain(text)
    expect(row.findAll('[title]').map((e) => e.attributes('title'))).toContain(text)
  }

  it('shows a path as it is, whole in the tooltip, and tells a session what it did', async () => {
    expect(LONG).toHaveLength(200)
    await history([LONG, FROM], async () => {
      git('rm', '-q', LONG)
      await move(FROM, TO)
    })
    await decisionsPage(
      { id: GONE, title: 'Regions are grouped', meta: { watches: [LONG] } },
      { id: FINE, title: 'The profile page', meta: { watches: [FROM] } }
    )
    const w = await review()
    await openList(w)
    whole(checkRows(w)[0], LONG)
    whole(checkRows(w)[1], FROM)
    whole(checkRows(w)[1], `Moved to ${TO}`)

    const flags = await memoryChecks(memoryDir, repo)
    expect(flags.map((f) => Object.keys(f).sort().join())).toEqual(
      Array(2).fill('detail,endLine,entryId,kind,page,startLine')
    )
    expect(flags[1].detail).toBe(
      'app/users/id/page.tsx was renamed to app/members/id/page.tsx on 2027-01-20'
    )
  })

  // Windows takes neither in a file name.
  it.skipIf(process.platform === 'win32')(
    'keeps a quote, and draws a line break in a name as a mark',
    async () => {
      // No space: an entry writes a watch with `-` in its place.
      const quoted = 'src/say-"hi".ts'
      await history([quoted, 'src/plain.ts'], async () => {
        git('rm', '-q', quoted)
        await move('src/plain.ts', 'src/two\nlines.ts')
      })
      await decisionsPage(
        { id: GONE, title: 'Greetings are short', meta: { watches: [quoted] } },
        { id: FINE, title: 'Plain is plain', meta: { watches: ['src/plain.ts'] } }
      )
      const w = await review()
      await openList(w)
      whole(checkRows(w)[0], quoted)
      whole(checkRows(w)[1], 'Moved to src/two⏎lines.ts')
    }
  )

  it('gives the path a line of its own when it does not fit beside the title', async () => {
    await flagged()
    const w = await review()
    await openList(w)
    const fact = rowOfKind(w, 'code-gone').find('p')
    expect(fact.classes()).toContain('flex-wrap')
    for (const part of fact.element.children) expect(part.classList).toContain('max-w-full')
    // A clash has no path: its title stays beside "Older:".
    expect(rowOfKind(w, 'clash').find('p').classes()).not.toContain('flex-wrap')
  })

  it('names the flagged entry of an id that stands twice', async () => {
    await decisionsPage(
      { id: GONE, title: 'Ship before March', meta: { expires: '2020-01-01' } },
      { id: GONE, title: 'Nothing ends here' }
    )
    const w = await review()
    await openList(w)
    expect(checkRows(w)).toHaveLength(1)
    const row = checkRows(w)[0]
    expect(row.find('[data-act="entry"]').text()).toBe('Ship before March')
    expect(row.text()).toContain('Expired on 2020-01-01')
    expect(row.text()).not.toContain(en.memoryPane.checks.badDate)
  })
})

describe('Open', () => {
  const openOn = async (row: ReturnType<VueWrapper['find']>): Promise<void> => {
    const button = row.find('[data-act="open"]')
    ;(button.element as HTMLElement).focus()
    await button.trigger('click')
  }

  it('gives the focus to the next row, then to the head, when the entry is gone', async () => {
    const also = { id: FINE, title: 'Widgets load once', meta: { watches: ['src/old.ts'] } }
    await decisionsPage(SEEDS.gone, SEEDS.clashA, SEEDS.clashB, also)
    const w = await review()
    await openList(w)
    expect(checkRows(w)).toHaveLength(3)

    const next = checkRows(w)[1].element
    await decisionsPage(SEEDS.clashA, SEEDS.clashB, also)
    await openOn(checkRows(w)[0])
    await until(() => checkRows(w).length === 2, 'the gone row leaves')
    await until(() => document.activeElement === next, 'the next row has the focus')

    // The last row has none below it.
    await decisionsPage(SEEDS.clashA, SEEDS.clashB)
    await openOn(checkRows(w)[1])
    await until(() => checkRows(w).length === 1, 'the gone row leaves')
    await until(() => document.activeElement === head(w).element, 'the head has the focus')
  })

  it('shows the decision as the page is now', async () => {
    await flagged()
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? '')
    }
    const w = await review()
    await openList(w)
    // Written while the pane shows the decisions it read before.
    await decisionsPage(SEEDS.fine, {
      id: GOTCHA,
      title: 'Widgets keep a newer loader',
      meta: { watches: ['src/old.ts'] }
    })
    noteMemoryWrite(memoryDir)
    await until(() => w.text().includes('Widgets keep a newer loader'), 'the new row is listed')
    await openOn(checkRows(w)[0])
    await until(() => scrolled.length > 0, 'the decision is shown')
    expect(scrolled[0]).toContain('Widgets keep a newer loader')
  })

  it('takes the newer of a clash', async () => {
    await flagged()
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? '')
    }
    const w = await review()
    await openList(w)
    await openOn(rowOfKind(w, 'clash'))
    await until(() => scrolled.length > 0, 'the decision is shown')
    expect(scrolled[0]).toBe(SEEDS.clashB.title)
  })

  it('says a typed page that was deleted is gone', async () => {
    await decisionsPage(SEEDS.fine)
    await gotcha(GOTCHA, { watches: ['src/old.ts'] })
    const opened = vi.spyOn(useHelpersStore(), 'addMarkdownHelper')
    const w = await review()
    await openList(w)
    await fs.rm(path.join(memoryDir, 'pages', 'gotcha-late.md'))
    await openOn(checkRows(w)[0])
    await until(() => w.text().includes(en.memoryPane.checks.entryGone), 'the line says it is gone')
    expect(opened).not.toHaveBeenCalled()
  })

  it('does nothing when the pane went to another folder while the entry was read', async () => {
    await decisionsPage(SEEDS.fine)
    await gotcha(GOTCHA, { watches: ['src/old.ts'] })
    const opened = vi.spyOn(useHelpersStore(), 'addMarkdownHelper')
    const real = api.markdownRead as (at: string) => Promise<unknown>
    let read!: { release: () => void }
    api.markdownRead = vi.fn((at: string) => {
      const next = held(() => real(at))
      read = next
      return next.answer
    })
    const w = await review()
    await openList(w)
    await openOn(checkRows(w)[0])
    const other = mkRealTmp('checks-pane-other-')
    dirs.push(other)
    await w.setProps({ pane: { id: 'h1', type: 'memory', folder: other } } as never)
    read.release()
    await quiet()
    expect(w.findComponent(MemoryChecksLine).exists()).toBe(true)
    expect(opened).not.toHaveBeenCalled()
  })
})

describe('when the checks are asked, again', () => {
  it('asks when the tab is opened, since code can move with no write', async () => {
    await decisionsPage(SEEDS.fine)
    const w = await review()
    await tabs(w)[0].trigger('click')
    // An ask made while another runs waits for it: nothing may be running when the count is read.
    await quiet()
    const before = asks()
    await tabs(w)[4].trigger('click')
    await until(() => asks() > before, 'asked when the tab is opened')
  })

  it('asks once more for a change that comes while it is being asked', async () => {
    await decisionsPage(SEEDS.fine)
    const w = await review()
    await quiet()
    const real = api.memoryChecks as (folder: string) => Promise<unknown>
    let first: { release: () => void } | undefined
    const later = vi.fn((folder: string) => {
      if (first) return real(folder)
      const next = held(() => real(folder))
      first = next
      return next.answer
    })
    api.memoryChecks = later
    noteMemoryWrite(memoryDir)
    noteMemoryWrite(memoryDir)
    expect(later).toHaveBeenCalledTimes(1)
    first!.release()
    await until(() => later.mock.calls.length === 2, 'asked once more')
    expect(line(w).exists()).toBe(true)
  })

  it('asks for a write to this memory or the global one, and no other', async () => {
    await decisionsPage(SEEDS.fine)
    await review()
    await quiet()
    const before = asks()
    const other = mkRealTmp('checks-pane-other-')
    dirs.push(other)
    noteMemoryWrite(memoryDirFor(other))
    await quiet()
    expect(asks()).toBe(before)
    noteMemoryWrite(globalRoot())
    await until(() => asks() === before + 1, 'asked for the global memory')
    noteMemoryWrite(memoryDir)
    await until(() => asks() === before + 2, 'asked for this memory')
  })

  it('does not ask while the pane is hidden, and asks when it is shown', async () => {
    await decisionsPage(SEEDS.fine)
    const w = await review()
    await quiet()
    await w.setProps({ concealed: true } as never)
    const before = asks()
    noteMemoryWrite(memoryDir)
    await quiet()
    expect(asks()).toBe(before)
    await w.setProps({ concealed: false } as never)
    await until(() => asks() === before + 1, 'asked when shown')
    await quiet()
    await w.setProps({ concealed: true } as never)
    await w.setProps({ concealed: false } as never)
    await quiet()
    // Nothing was written meanwhile.
    expect(asks()).toBe(before + 1)
  })
})

// Windows takes neither in a file name.
describe.skipIf(process.platform === 'win32')('a path that would reorder its line', () => {
  it('is drawn with a mark in place of the character that would', async () => {
    const name = 'src/abc\u202Edef.ts'
    await file(name, 'export const x = 1\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'add')
    git('rm', '-q', name)
    git('commit', '-q', '-m', 'drop')
    await decisionsPage({ id: GONE, title: 'Names are plain', meta: { watches: [name] } })
    const w = await review()
    await openList(w)
    expect(checkRows(w)[0].text()).toContain('src/abc\uFFFDdef.ts')
    expect(checkRows(w)[0].text()).not.toContain('\u202E')
  })
})

// ---- Closing points -----------------------------------------------------------

describe('the last of the list', () => {
  it('leaves the focus on the line when the only entry is gone', async () => {
    await decisionsPage(SEEDS.gone, SEEDS.fine)
    const w = await review()
    await openList(w)
    expect(checkRows(w)).toHaveLength(1)
    await decisionsPage(SEEDS.fine)
    const open = checkRows(w)[0].find('[data-act="open"]')
    ;(open.element as HTMLElement).focus()
    await open.trigger('click')
    await until(() => !head(w).exists(), 'the list leaves with its row')
    await until(() => document.activeElement === line(w).element, 'the line has the focus')
  })

  // What is drawn is checked on the running app: jsdom lays nothing out.
  it('draws the dot beside the path, not in it, and clips it off a line of its own', async () => {
    await flagged()
    const w = await review()
    await openList(w)
    const fact = rowOfKind(w, 'code-gone').find('p')
    expect(fact.text()).not.toContain('·')
    expect(fact.classes()).toContain('[clip-path:inset(-4px_-4px_-4px_-3px)]')
    const path = fact.element.children[1]
    expect(path.classList).toContain("before:content-['·']")
    expect(path.classList).toContain('before:absolute')
  })
})

describe('an id that stands twice', () => {
  it('reads the date written on each entry, not on the last of the id', async () => {
    await decisionsPage(
      { id: GONE, title: 'Nothing ends here' },
      { id: GONE, title: 'Ship before March', meta: { expires: '2020-01-01' } }
    )
    expect((await memoryChecks(memoryDir, repo)).map((f) => f.detail)).toEqual([
      'its last day was 2020-01-01'
    ])
  })
})

describe.skipIf(process.platform === 'win32')('the Arabic letter mark', () => {
  it('is drawn with a mark too: it sets a direction', async () => {
    const name = 'src/abc\u061Cdef.ts'
    await file(name, 'export const x = 1\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'add')
    git('rm', '-q', name)
    git('commit', '-q', '-m', 'drop')
    await decisionsPage({ id: GONE, title: 'Names are plain', meta: { watches: [name] } })
    const w = await review()
    await openList(w)
    expect(checkRows(w)[0].text()).toContain('src/abc\uFFFDdef.ts')
  })
})
