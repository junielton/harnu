// @vitest-environment jsdom
/**
 * Memory first use (spec docs/specs/2026-12-29-memory-first-use/spec.md), where the safe store's
 * pieces sit: AC-15, AC-16, AC-18, AC-19 and AC-22. The pane is mounted against a fake main; where
 * the answer is main's to give (what waits, what notifies, which checkout), against the real one
 * over an invented repository under a fake home.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { useUiStore } from '@renderer/stores/ui'
import { useMemoryStore } from '@renderer/stores/memory'
import { useNotificationsStore } from '@renderer/stores/notifications'
import { useSessionsStore } from '@renderer/stores/sessions'
import SidebarNeedsYou from '../src/renderer/src/components/SidebarNeedsYou.vue'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import { registerMemoryReadHandlers } from '../src/main/memory-ipc'
import { createPromptIndex, type PromptSession } from '../src/main/mcp/prompt-index'
import { digestRefusal, sessionDigestsStamp } from '../src/main/session-digests'
import { renderEntryMeta } from '../src/main/mcp/memory-entries'
import { renderProvenance } from '../src/main/mcp/memory-core'
import { mkRealTmp } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const h = vi.hoisted(() => ({
  userDataDir: '',
  repo: '',
  /** Worktrees the sidebar holds besides the repository. */
  linked: [] as string[],
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>(),
  /** What main pushed to the window. */
  sent: [] as string[],
  /** Operating-system notifications main made. */
  notified: 0
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  Notification: class {
    static isSupported = (): boolean => true
    constructor() {
      h.notified++
    }
    on(): void {
      // Nothing is listened for.
    }
    show(): void {
      // No window to show it in.
    }
  },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [{ webContents: { send: (channel: string) => void h.sent.push(channel) } }]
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
  readUserProjects: async (): Promise<unknown> => ({
    projects: [h.repo, ...h.linked].map((p) => ({ path: p }))
  })
}))

useFakeHome()

const dirs: string[] = []
beforeAll(() => {
  h.userDataDir = mkRealTmp('placement-ud-')
  dirs.push(h.userDataDir)
  registerMemoryReadHandlers()
})
afterAll(async () => {
  await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true })))
})

const REPO = '/home/user/example-web'

const entry = (id: string, title: string): object => ({
  id,
  page: 'decisions',
  title,
  file: `${REPO}/.harnu/memory/decisions.md`
})
const ROWS = [
  {
    flag: { entryId: 'e-bbbbbbbb', kind: 'clash', detail: 'd', other: 'e-cccccccc' },
    entryIds: ['e-bbbbbbbb', 'e-cccccccc'],
    entries: [
      entry('e-bbbbbbbb', 'Dates are stored in local time'),
      entry('e-cccccccc', 'Dates are stored in UTC')
    ]
  },
  {
    flag: { entryId: 'e-aaaaaaaa', kind: 'code-gone', detail: 'src/old.ts was deleted' },
    entryIds: ['e-aaaaaaaa'],
    entries: [entry('e-aaaaaaaa', 'Search reads the old list')],
    path: 'src/old.ts'
  }
]

let api: Record<string, ReturnType<typeof vi.fn>>
let wrappers: VueWrapper[] = []

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  i18n.global.locale.value = 'en'
  api = {
    memoryRead: vi.fn(async () => ({
      ok: true,
      data: { exists: true, hot: '# Hot', decisions: '# Decisions', timeline: [], index: null }
    })),
    memoryChecks: vi.fn(async () => ({
      ok: true,
      data: { rows: structuredClone(ROWS), gitMissing: false }
    })),
    memoryProposals: vi.fn(async () => ({
      ok: true,
      data: {
        parked: [
          {
            id: 'p1',
            title: 'Local',
            body: 'Body',
            kind: 'rule',
            digest: 'sessions/2026-11-10-00000001',
            digestMissing: false,
            spans: [],
            duplicate: false,
            weak: false,
            replaces: null,
            replacedBy: null,
            reason: 'rule'
          }
        ],
        applied: []
      }
    })),
    memoryProposalsWaiting: vi.fn(async () => ({ ok: true, data: [] })),
    memoryGlobalList: vi.fn(async () => ({ ok: true, data: { pending: [], accepted: [] } })),
    memoryConsolidationView: vi.fn(async () => ({ ok: false, code: 'outside-roots' })),
    memoryGraph: vi.fn(async () => ({ ok: false, error: 'read-failed' })),
    memoryImport: vi.fn(async () => ({ ok: true, checkout: REPO, state: { phase: 'idle' } })),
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

async function pane(): Promise<VueWrapper> {
  const wrapper = mount(MemoryPane, {
    props: { pane: { id: 'h1', type: 'memory', folder: REPO }, worktreePath: REPO } as never,
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

const tabs = (w: VueWrapper): ReturnType<VueWrapper['findAll']> => w.findAll('[role="tab"]')

describe('the checks in the pane', () => {
  it('checks live in review', async () => {
    const w = await pane()
    await tabs(w)[1].trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="memory-checks-line"]').exists()).toBe(false)

    await tabs(w)[4].trigger('click')
    await flushPromises()
    const review = w.find('[data-testid="memory-body"]')
    const line = review.find('[data-testid="memory-checks-line"]')
    expect(line.exists()).toBe(true)
    // Between what waits and the two folded lists.
    const order = review
      .findAll(
        '[data-proposal], [data-testid="memory-checks-line"], [data-testid="memory-fold-applied"]'
      )
      .map((el) => el.attributes('data-testid') ?? el.attributes('data-proposal'))
    expect(order).toEqual(['p1', 'memory-checks-line', 'memory-fold-applied'])

    await line.find('[data-act="checks"]').trigger('click')
    expect(line.element.textContent!.trim().endsWith(en.memoryPane.checks.fixHint)).toBe(true)
    for (const button of line.findAll('[data-act="dismiss"]')) {
      expect(button.attributes('title')).toBe(en.memoryPane.checks.dismissHint)
    }
    expect(line.findAll('[data-act="dismiss"]')).toHaveLength(2)
  })

  it('flagged entries count on the tab and never notify', async () => {
    const memory = useMemoryStore()
    const toasts = useUiStore()
    const w = await pane()
    // One waits for a yes, three need a look.
    const count = tabs(w)[4].find('[data-testid="memory-review-count"]')
    expect(count.text()).toBe('4')
    await memory.loadWaiting()
    expect(memory.waiting).toEqual([])
    expect(toasts.toasts).toEqual([])
    expect(Object.keys(api).filter((k) => /notif|activity/i.test(k))).toEqual([])
  })
})

// ---- AC-15, AC-16: the history button -----------------------------------------

const NOW = Date.now()
const statusOf = (over: object = {}): object => ({
  enabled: true,
  folderMissing: false,
  lastSnapshotAt: NOW,
  lastFailure: null,
  pages: 42,
  held: [],
  leftOut: [],
  notFollowed: null,
  projectKnown: true,
  setAside: null,
  ...over
})
const gone = (p: string, why = 'missing'): object => ({ path: p, why, commit: 'c0' })

/** The history's answers, this project's and every project's. */
function historyIs(project: object = {}, global: object = {}): void {
  api.memoryHistoryStatus = vi.fn(async (scope: { global?: boolean }) => ({
    ok: true,
    status: statusOf(scope.global ? global : project)
  }))
  api.memoryHistoryList = vi.fn(async () => ({ ok: true, rows: [], next: null }))
}

const button = (w: VueWrapper): ReturnType<VueWrapper['find']> =>
  w.find('[data-testid="memory-history-button"]')

describe('the history button', () => {
  it('history opens from the header', async () => {
    historyIs()
    const w = await pane()
    // Five tabs, and none of them is the history.
    expect(tabs(w)).toHaveLength(5)
    expect(tabs(w).map((t) => t.text())).not.toContain(en.memoryPane.history.title)
    const reload = w.find(`header [aria-label="${en.memoryPane.reload}"]`)
    expect(button(w).element.getAttribute('style')).toBe(reload.element.getAttribute('style'))
    expect(button(w).element.nextElementSibling).toBe(reload.element)
    expect(button(w).attributes('title')).toBe(en.memoryPane.history.title)

    await tabs(w)[1].trigger('click')
    await button(w).trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="memory-history"]').exists()).toBe(true)
    expect(w.find('[data-testid="memory-body"]').isVisible()).toBe(false)
    expect(tabs(w).map((t) => t.attributes('aria-selected'))).not.toContain('true')

    await w.find('[data-act="back"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="memory-history"]').exists()).toBe(false)
    expect(tabs(w)[1].attributes('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(button(w).element)
  })

  it('held pages colour the history button', async () => {
    const held = [gone('decisions.md'), gone('hot.md')]
    const cases: [object, object, string][] = [
      [{ held }, {}, 'History: 2 pages disappeared'],
      [{}, { held }, 'History: 2 pages of every project disappeared'],
      [{ held }, { held: [held[0]] }, 'History: 2 pages disappeared'],
      [{ lastFailure: { at: NOW, message: 'x' } }, {}, 'History: the last save failed']
    ]
    historyIs()
    const calm = await pane()
    const box = button(calm)
    expect(box.classes()).not.toContain('text-warning')
    const shape = box.attributes('style')
    for (const [project, global, says] of cases) {
      historyIs(project, global)
      const w = await pane()
      expect(button(w).classes(), says).toContain('text-warning')
      expect(button(w).attributes('title')).toBe(says)
      expect(button(w).attributes('aria-label')).toBe(says)
      // Colour and tooltip only.
      expect(button(w).attributes('style')).toBe(shape)
      expect(button(w).findAll('*').length).toBe(box.findAll('*').length)
    }
  })
})

// ---- AC-22: the kept-sessions row ---------------------------------------------

describe('the history view the button opens', () => {
  async function opened(project: object, global: object): Promise<VueWrapper> {
    historyIs(project, global)
    const w = await pane()
    await button(w).trigger('click')
    await flushPromises()
    return w
  }

  it('is on the memory that is held, this project first', async () => {
    const held = [gone('decisions.md'), gone('hot.md')]
    const cases: [string, object, object, object][] = [
      ['every project alone', {}, { held }, { global: true }],
      ['this project alone', { held }, {}, { folder: REPO }],
      ['both', { held }, { held }, { folder: REPO }]
    ]
    for (const [name, project, global, scope] of cases) {
      const w = await opened(project, global)
      expect(api.memoryHistoryList, name).toHaveBeenCalledTimes(1)
      expect(api.memoryHistoryList, name).toHaveBeenLastCalledWith(scope, expect.anything())
      expect(w.find('[data-testid="history-held"]').exists(), name).toBe(true)
      w.unmount()
    }
  })

  it('says a page of every project was emptied or lost, not that it disappeared', async () => {
    const w = await opened({}, { held: [gone('rule-a.md', 'emptied')] })
    expect(button(w).attributes('title')).toBe(
      'History: 1 page of every project disappeared or lost most of its text'
    )
    expect(w.find('[data-testid="history-held"]').text()).toContain(
      '1 page disappeared or lost most of its text.'
    )
  })
})

describe('the kept-sessions row', () => {
  const kept = (count: number): void => {
    api.memoryKeptCount = vi.fn(async () => ({ ok: true, count }))
    api.memoryKeptForget = vi.fn(async () => ({ ok: true, count }))
  }
  const row = (w: VueWrapper): ReturnType<VueWrapper['find']> =>
    w.find('[data-testid="memory-kept"]')

  it('sits in the foot under sessions, above the import strip', async () => {
    kept(3)
    const w = await pane()
    expect(row(w).exists()).toBe(false)
    await tabs(w)[2].trigger('click')
    await flushPromises()
    expect(api.memoryKeptCount).toHaveBeenCalledWith(REPO)
    const foot = w.find('[data-testid="memory-body"]').element.nextElementSibling!
    expect(foot.contains(row(w).element)).toBe(true)
    const strip = foot.querySelector('[data-testid="memory-import"]')!
    expect(
      row(w).element.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    for (const other of [0, 1, 3, 4]) {
      await tabs(w)[other].trigger('click')
      await flushPromises()
      expect(row(w).exists(), `tab ${other}`).toBe(false)
    }

    historyIs()
    await tabs(w)[2].trigger('click')
    await flushPromises()
    await button(w).trigger('click')
    await flushPromises()
    expect(row(w).isVisible()).toBe(false)
  })

  it('stays mounted with no row, so it can say Forgotten', async () => {
    kept(1)
    const w = await pane()
    await tabs(w)[2].trigger('click')
    await flushPromises()
    for (const act of ['ask', 'yes']) {
      await row(w).find(`[data-act="${act}"]`).trigger('click')
      await flushPromises()
    }
    // The row says the word for a few seconds first.
    await vi.waitFor(() => expect(row(w).exists()).toBe(false), { timeout: 8_000 })
    const live = [...w.element.querySelectorAll('[aria-live="polite"]')].map((e) => e.textContent)
    expect(live).toContain(en.memoryPane.kept.done)
  })

  it('an empty memory is top-aligned on sessions, so the row moves nothing', async () => {
    kept(3)
    api.memoryRead = vi.fn(async () => ({
      ok: true,
      data: { exists: false, hot: null, decisions: null, timeline: [], index: null }
    }))
    const w = await pane()
    const empty = (): string[] => w.find('[data-testid="memory-body"] > div').classes()
    expect(empty()).toContain('justify-center')
    await tabs(w)[2].trigger('click')
    await flushPromises()
    expect(row(w).exists()).toBe(true)
    expect(empty()).toContain('justify-start')
    expect(empty()).not.toContain('justify-center')
  })
})

// ---- AC-17: as drawn ----------------------------------------------------------

describe('what the mockup draws', () => {
  it('stacks Restore memory over Restore from backup in the empty state', async () => {
    historyIs({ held: [gone('decisions.md'), gone('hot.md')] })
    api.memoryRead = vi.fn(async () => ({
      ok: true,
      data: { exists: false, hot: null, decisions: null, timeline: [], index: null }
    }))
    const w = await pane()
    const acts = w.find('[data-testid="memory-backup"] [data-act="restore-all"]').element
    const row = acts.closest('[data-testid="memory-backup"]')!
    expect(row.querySelector('[data-act="backup-load"]')).not.toBeNull()
    expect([...row.classList]).toEqual(expect.arrayContaining(['flex-col', 'items-center']))
    expect((row as HTMLElement).style.gap).toBe('10px')
  })

  it('heads what waits with an eyebrow', async () => {
    const parked = {
      id: '2026-12-29-1',
      digest: 'sessions/2026-12-29-a1b2c3d4',
      digestMissing: false,
      spans: [],
      title: 'Run the type check before a commit',
      body: 'So a red build is seen here.',
      kind: 'rule',
      duplicate: false,
      reason: 'rule',
      replaces: null,
      weak: false,
      replacedBy: null
    }
    api.memoryProposals = vi.fn(async () => ({
      ok: true,
      data: { parked: [parked], applied: [] }
    }))
    const w = await pane()
    await tabs(w)[4].trigger('click')
    await flushPromises()
    const heading = w.findAll('h3').find((h3) => h3.text() === en.memoryPane.proposed.waiting)!
    expect(heading.classes()).toContain('eyebrow')
  })
})

// ---- A Forget that was cut short ----------------------------------------------

describe('a Forget that was cut short', () => {
  const AT = '2026-12-20T10:00:00.000Z'

  /** What the real erase says when the files of one side cannot be written over. */
  async function eraseError(
    broken: ('prompt-index' | 'command-log')[],
    unreadable = false
  ): Promise<string> {
    const repo = mkRealTmp('placement-forget-')
    dirs.push(repo)
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
    const sessionId = '00000001-0000-4000-8000-000000000000'
    const transcriptPath = path.join(repo, 'transcript', `${sessionId}.jsonl`)
    const lines = [
      {
        uuid: 'u-1',
        type: 'user',
        timestamp: AT,
        message: { role: 'user', content: 'walrus in the search box' },
        origin: { kind: 'human' },
        turnOrigin: 'human'
      },
      {
        uuid: 'a-1',
        type: 'assistant',
        timestamp: AT,
        message: {
          id: 'm-1',
          role: 'assistant',
          content: [{ type: 'tool_use', id: 't-1', name: 'Bash', input: { command: 'npm test' } }]
        }
      },
      {
        uuid: 'r-1',
        type: 'user',
        timestamp: AT,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't-1', content: '12 tests passed' }]
        }
      }
    ]
    await fs.mkdir(path.dirname(transcriptPath), { recursive: true })
    await fs.writeFile(transcriptPath, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
    const sessions: PromptSession[] = [{ sessionId, transcriptPath, folder: repo }]
    const data = mkRealTmp('placement-index-')
    dirs.push(data)
    const index = createPromptIndex({
      dir: () => path.join(data, 'prompt-index'),
      sessions: async () => sessions,
      refusal: digestRefusal,
      switchStamp: sessionDigestsStamp
    })
    try {
      await index.refresh()
      // There, and not to be read: a folder where the transcript was.
      if (unreadable) {
        await fs.rm(transcriptPath)
        await fs.mkdir(transcriptPath)
      }
      // Each side refuses to write over a file from a newer Harnu.
      for (const side of broken) {
        const names = (await fs.readdir(path.join(data, side))).filter((n) => /\.jsonl?$/.test(n))
        expect(names.length, side).toBeGreaterThan(0)
        for (const name of names) {
          const at = path.join(data, side, name)
          const text = await fs.readFile(at, 'utf8')
          await fs.writeFile(at, text.replace(/"(schema|v|version)":\s*\d+/, '"$1":999'))
        }
      }
      const error = await index.forget(repo).then(
        () => null,
        (e: Error) => e
      )
      expect(error).not.toBeNull()
      // As the renderer receives it.
      return `Error invoking remote method 'memory:kept:forget': Error: ${error!.message}`
    } finally {
      index.close()
      await index.settled()
    }
  }

  async function forgetWith(message: string, messages: typeof en = en): Promise<string> {
    api.memoryKeptCount = vi.fn(async () => ({ ok: true, count: 2 }))
    api.memoryKeptForget = vi.fn(async () => {
      throw new Error(message)
    })
    const w = await pane()
    await tabs(w)[2].trigger('click')
    await flushPromises()
    for (const act of ['ask', 'yes']) {
      await w.find(`[data-testid="memory-kept"] [data-act="${act}"]`).trigger('click')
      await flushPromises()
    }
    const said = w.find('[data-testid="memory-kept"]')
    // What to press is there, and can be pressed.
    expect(said.find('[data-act="ask"]').text()).toBe(messages.memoryPane.kept.forget)
    return said.text()
  }

  it('says which part is left and what to press', async () => {
    const kept = en.memoryPane.kept as Record<string, string>
    const commands = await eraseError(['command-log'])
    expect(commands).toContain('the command log could not be erased')
    expect(await forgetWith(commands)).toContain(kept.commandsLeft)

    const prompts = await eraseError(['prompt-index'])
    expect(prompts).toContain('the typed prompts could not be erased')
    expect(await forgetWith(prompts)).toContain(kept.promptsLeft)

    const both = await eraseError(['prompt-index', 'command-log'])
    expect(await forgetWith(both)).toContain(en.memoryPane.kept.failed)
    for (const messages of [en, ptBR]) {
      const words = messages.memoryPane.kept as Record<string, string>
      for (const key of ['commandsLeft', 'promptsLeft']) {
        expect(words[key]).toContain(words.forget)
      }
    }
  })

  it('says nothing was erased of the prompts when some of their text may remain', async () => {
    // The command log cannot be rewritten, and one transcript cannot be read: two failures.
    const message = await eraseError(['command-log'], true)
    expect(message).not.toContain('the typed prompts were erased')
    for (const [locale, messages] of [
      ['en', en],
      ['pt-BR', ptBR]
    ] as const) {
      i18n.global.locale.value = locale
      const said = await forgetWith(message, messages)
      i18n.global.locale.value = 'en'
      expect(said, locale).toContain(messages.memoryPane.kept.failed)
      expect(said, locale).not.toContain(messages.memoryPane.kept.commandsLeft)
    }
  })
})

// ---- The words ----------------------------------------------------------------

describe('the words for summaries', () => {
  it('the folder menu and the disclosure say summaries, not digests', () => {
    const keys = [
      'sessionDigestsOn',
      'sessionDigestsOff',
      'sessionDigestsStopped',
      'memoryConsolidationDisclosure',
      'memoryConsolidationRollupDisclosure'
    ] as const
    for (const key of keys) {
      expect(en.folderMenu[key], key).toMatch(/summar/i)
      expect(en.folderMenu[key], key).not.toMatch(/digest/i)
      expect(ptBR.folderMenu[key], key).toMatch(/resumo/i)
      expect(ptBR.folderMenu[key], key).not.toMatch(/digest/i)
    }
  })
})

// ---- The real main ------------------------------------------------------------

function git(cwd: string, ...args: string[]): void {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith('GIT_') || name.startsWith('GIT_CONFIG')
    )
  )
  execFileSync(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args
    ],
    { cwd, env, stdio: 'ignore' }
  )
}

const invoke = async (channel: string, args?: unknown): Promise<unknown> =>
  structuredClone(await h.handlers.get(channel)!({}, args))

/** The fake main's answers give way to the real handlers, over one invented repository. */
async function realMain(): Promise<string> {
  const repo = mkRealTmp('placement-repo-')
  dirs.push(repo)
  h.repo = repo
  h.linked = []
  h.sent = []
  h.notified = 0
  git(repo, 'init', '-q', '-b', 'main')
  await fs.writeFile(path.join(repo, '.gitignore'), '.harnu/\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'first')
  // Two decisions that disagree: two entries that need a look, and nothing that waits.
  const block = (id: string, title: string, over: object = {}): string =>
    `## ${title}\n\nBecause it holds.\n\n` +
    `${renderEntryMeta({ validFrom: '2027-01-01', watches: ['dates'], ...over, id })}\n` +
    `${renderProvenance({ author: 'agent', at: '2027-01-01' })}\n`
  await fs.mkdir(path.join(repo, '.harnu', 'memory'), { recursive: true })
  await fs.writeFile(
    path.join(repo, '.harnu', 'memory', 'decisions.md'),
    `# Decisions\n\n${block('e-bbbbbbbb', 'Dates are stored in local time')}\n` +
      block('e-cccccccc', 'Dates are stored in UTC', { contradicts: 'e-bbbbbbbb' })
  )
  Object.assign(api, {
    memoryRead: vi.fn((folder: string) => invoke('memory:read', { folder })),
    memoryChecks: vi.fn((folder: string) => invoke('memory:checks:list', { folder })),
    memoryProposals: vi.fn((folder: string) => invoke('memory:proposals:list', { folder })),
    memoryProposalsWaiting: vi.fn(() => invoke('memory:proposals:waiting')),
    memoryGlobalList: vi.fn(() => invoke('memory:global:list')),
    memoryConsolidationView: vi.fn((folder: string) =>
      invoke('memory:consolidation:view', { folder })
    )
  })
  return repo
}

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

describe('what main says', () => {
  it('flagged entries add no Needs you row, toast or Activity entry', async () => {
    const repo = await realMain()
    const needsYou = mount(SidebarNeedsYou, {
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    wrappers.push(needsYou)
    const w = mount(MemoryPane, {
      props: { pane: { id: 'h2', type: 'memory', folder: repo }, worktreePath: repo } as never,
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    wrappers.push(w)
    const count = (): string => {
      const n = tabs(w)[4]?.find('[data-testid="memory-review-count"]')
      return n?.exists() ? n.text() : ''
    }
    await until(() => count() !== '', 'the count on review')
    expect(count()).toBe('2')

    const memory = useMemoryStore()
    await memory.loadWaiting()
    await memory.loadGlobal()
    expect(api.memoryProposalsWaiting).toHaveBeenCalled()
    expect(memory.waiting).toEqual([])
    expect(needsYou.find('[data-needs-you-memory]').exists()).toBe(false)
    expect(needsYou.find('[data-needs-you-lessons]').exists()).toBe(false)
    expect(useSessionsStore().inboxCount).toBe(0)
    expect(useUiStore().toasts).toEqual([])
    expect(useNotificationsStore().records).toEqual([])
    expect(h.notified).toBe(0)
    expect(h.sent.filter((c) => c !== 'memory:checks:changed')).toEqual([])
  })

  it('a linked worktree switches the repository also when the import state fails', async () => {
    const repo = await realMain()
    // Outside .claude/worktrees: only git knows whose it is.
    const linked = `${repo}-search`
    dirs.push(linked)
    git(repo, 'worktree', 'add', '-q', '-b', 'search', linked)
    h.linked = [linked]
    api.memoryImport = vi.fn(async () => {
      throw new Error('late')
    })
    api.memoryConsolidationSet = vi.fn(async (_: string, on: boolean) => ({
      ok: true,
      enabled: on
    }))
    const w = mount(MemoryPane, {
      props: { pane: { id: 'h3', type: 'memory', folder: linked }, worktreePath: linked } as never,
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    wrappers.push(w)
    await flushPromises()
    await tabs(w)[4].trigger('click')
    await until(() => w.find('[data-act="consolidation-on"]').exists(), 'the switch')
    await w.find('[data-act="consolidation-on"]').trigger('click')
    expect(useSessionsStore().consolidationPrompt).toBe(repo)
  })
})
