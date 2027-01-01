// @vitest-environment jsdom
/**
 * Artifacts S-4: reopening from the index, in main (docs/specs/2026-12-30-artifacts/spec.md, AC-19, AC-20, AC-27).
 *
 * Real git checkouts, the real store, the real page open and the real file readers; only the command bridge to the
 * renderer and the page's native view are recorded. AC-13 runs the whole route: the real index store, main's reopen,
 * the real command router and the real main area.
 */
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { mkdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import {
  bootShell,
  fakeApi,
  resetShell,
  settle,
  type ShellEnv,
  loadShell,
  SHELL_LOAD_TIMEOUT
} from './helpers/tab-shell-env'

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

// jsdom has no layout, and the markdown pane's editor measures ranges.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList
installJsdomSvgShim()
vi.mock('electron', () => ({
  ipcMain: { handle: () => {}, on: () => {} },
  app: { getPath: () => '/nowhere', isPackaged: false }
}))

const sidebar = vi.hoisted(() => ({ paths: [] as string[] }))
vi.mock('../src/main/user-projects', async (orig) => ({
  ...(await orig<typeof import('../src/main/user-projects')>()),
  readUserProjects: async () => ({ projects: sidebar.paths.map((path) => ({ path })) })
}))
vi.mock('../src/main/claude-reader', async (orig) => ({
  ...(await orig<typeof import('../src/main/claude-reader')>()),
  scanFolders: async () => []
}))

import { readMarkdownFile } from '../src/main/markdown-read'
import { readCanvasFile } from '../src/main/canvas-read'
import { emptyCanvasDocument } from '../src/main/canvas-core'
import {
  createArtifactStore,
  resetArtifactStores,
  type RecordInput
} from '../src/main/artifacts/store'
import { listArtifacts } from '../src/main/artifacts/list'
import { artifactFile, openArtifact, type OpenArtifactDeps } from '../src/main/artifacts/open'
import { openOperatorPage } from '../src/main/browser/open-page'
import { createBrowserAccess } from '../src/main/browser/access'
import { createBrowserRegistry, MAX_AGENT_PANES_PER_FOLDER } from '../src/main/browser/registry'
import { buildPageUrl, folderIdOf } from '../src/main/browser/page-url'
import { createWalkStore } from '../src/main/walk/walk-store'
import { libraryList, loadWalk, rerunWalk } from '../src/main/walk/walk-ipc'
import { createWalkService } from '../src/main/walk/walk-service'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import type { WalkScript } from '../src/shared/walk-schema'
import type { ArtifactRecord } from '../src/shared/artifacts'

const ONE = 'aaaaaaaa-1111-4111-8111-111111111111'
const BOARD = JSON.stringify(emptyCanvasDocument('2026-12-01T10:00:00.000Z'))

let base: string
let repo: string
let tick = Date.parse('2026-12-01T10:00:00Z')

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'pipe' })
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'dev@example.com')
  git(dir, 'config', 'user.name', 'Dev')
  writeFileSync(join(dir, '.gitignore'), '.harnu/\n')
  writeFileSync(join(dir, 'README.md'), '# Example web\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'init')
}

function worktree(name: string): string {
  const dir = join(base, name)
  git(repo, 'worktree', 'add', '-q', '-b', name, dir)
  return dir
}

function file(root: string, rel: string, body: string | Buffer): string {
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, body)
  return abs
}

async function record(folder: string, target: RecordInput['target']): Promise<ArtifactRecord> {
  const rec = await createArtifactStore(folder, { now: () => (tick += 1000) }).record({
    worktree: folder,
    via: 'open_file',
    sessionId: ONE,
    sessionName: 'Fix the queue',
    target
  })
  return rec!
}

/** One of each kind, made in `tree`. */
async function oneOfEach(tree: string): Promise<Record<string, ArtifactRecord>> {
  const doc = await record(tree, { file: file(tree, '.harnu/out/notes.md', '# Notes\n') })
  const image = await record(tree, {
    file: file(tree, '.harnu/out/shot.png', Buffer.from('89504e470d0a1a0a', 'hex'))
  })
  const canvas = await record(tree, {
    file: file(tree, '.harnu/out/canvas/flow.harnucanvas.json', BOARD)
  })
  const page = await record(tree, {
    file: file(tree, '.harnu/out/panel.html', '<title>Panel</title><p>hi</p>')
  })
  const script = {
    title: 'Replay checks',
    purpose: 'check',
    source: { kind: 'branch', branch: 'main' },
    checks: [
      {
        id: 'one',
        title: 'Open the list',
        why: 'So the queue is visible.',
        where: { text: 'The dashboard' },
        do: [{ text: 'Open it', see: 'A list' }],
        passes: 'A list shows.',
        nothingFromHere: 'It needs eyes.'
      }
    ]
  } as unknown as WalkScript
  const walks = createWalkStore(tree)
  const made = await walks.createWalk(script, { sessionId: ONE })
  const walk = await record(tree, { walkId: made.walkId, title: script.title })
  return { doc, image, canvas, page, walk }
}

interface Rig {
  deps: OpenArtifactDeps
  sent: Array<{ command: string; payload: Record<string, unknown> }>
  created: Array<{ paneId: string; url: string }>
  registry: ReturnType<typeof createBrowserRegistry>
}

function rig(): Rig {
  const sent: Rig['sent'] = []
  const created: Rig['created'] = []
  let seq = 0
  const registry = createBrowserRegistry(() => 1000)
  const pages = {
    folderFor: async (folder: string) => {
      try {
        return { folder, realFolder: realpathSync(folder) }
      } catch {
        return null
      }
    },
    fs: fs.promises,
    urlFor: (real: string, rel: string) => buildPageUrl(folderIdOf(real), rel)
  }
  const deps: OpenArtifactDeps = {
    knownFolder: async (path) => sidebar.paths.includes(path),
    dispatch: async (command, payload) => {
      sent.push({ command, payload: payload as Record<string, unknown> })
      const p = payload as Record<string, unknown>
      return { paneId: (p.paneId as string) ?? `h-${++seq}` }
    },
    openPage: ({ folder, file: page, ownerSessionId }) =>
      openOperatorPage({ folder, file: page, ownerSessionId }, {
        now: () => 1000,
        newPaneId: () => `bp-${++seq}`,
        registry,
        host: {
          create: (a: { paneId: string; url: string }) => void created.push(a),
          info: () => undefined,
          publishFlag: () => {}
        },
        access: createBrowserAccess(() => 1000),
        pages,
        folderBlocked: () => false
      } as never)
  }
  return { deps, sent, created, registry }
}

// The shell's first load can outlast a test's timeout (see `loadShell`).
beforeAll(async () => {
  await loadShell()
  await import('../src/renderer/src/lib/artifact-origin')
  await import('../src/renderer/src/stores/artifacts')
  await import('../src/renderer/src/stores/command-router')
  await import('../src/renderer/src/stores/command-dispatch')
}, SHELL_LOAD_TIMEOUT)

beforeEach(() => {
  base = mkRealTmp('harnu-artifacts-open-')
  repo = join(base, 'example-web')
  initRepo(repo)
  sidebar.paths = [repo]
  resetArtifactStores()
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('shows or reopens each kind', () => {
  it.each(['doc', 'image', 'canvas'])(
    'reopens a %s through pane.openMarkdown, in its own worktree',
    async (kind) => {
      const tree = worktree('feature-tree')
      sidebar.paths = [repo, tree]
      const made = await oneOfEach(tree)
      const r = rig()
      const rec = made[kind]!

      const res = await openArtifact({ id: rec.id, folder: repo }, r.deps)

      expect(res).toMatchObject({ ok: true, folder: tree })
      expect(r.sent).toHaveLength(1)
      expect(r.sent[0]!.command).toBe('pane.openMarkdown')
      expect(r.sent[0]!.payload).toMatchObject({
        worktreePath: tree,
        cwd: tree,
        filePath: join(tree, rec.source!.path),
        ownerSessionId: ONE,
        artifactId: rec.id,
        reopen: true
      })
    }
  )

  it('reopens a page as a live panel, owned by its session, and loads it', async () => {
    const made = await oneOfEach(repo)
    const r = rig()

    const res = await openArtifact({ id: made.page!.id, folder: repo }, r.deps)

    expect(res).toMatchObject({ ok: true, folder: repo })
    expect(r.created).toHaveLength(1)
    expect(r.sent[0]!.command).toBe('pane.browser')
    expect(r.sent[0]!.payload).toMatchObject({
      worktreePath: repo,
      paneId: r.created[0]!.paneId,
      ownerSessionId: ONE,
      artifactId: made.page!.id,
      pagePath: '.harnu/out/panel.html',
      reopen: true
    })
    // The page event route reads the owner from main's own record of the pane.
    expect(r.registry.get(r.created[0]!.paneId)?.ownerSessionId).toBe(ONE)
  })

  it('gives a page that is already open its owner back, in the same pane', async () => {
    const made = await oneOfEach(repo)
    const r = rig()
    await r.deps.openPage({
      folder: repo,
      file: join(repo, '.harnu/out/panel.html'),
      ownerSessionId: null
    })
    const paneId = r.created[0]!.paneId
    expect(r.registry.get(paneId)?.ownerSessionId).toBeFalsy()

    await openArtifact({ id: made.page!.id, folder: repo }, r.deps)

    expect(r.created).toHaveLength(1)
    expect(r.registry.get(paneId)?.ownerSessionId).toBe(ONE)
  })

  it('reopens and loads a page with four agent panes already open', async () => {
    const made = await oneOfEach(repo)
    const r = rig()
    for (let i = 0; i < MAX_AGENT_PANES_PER_FOLDER; i++) {
      r.registry.add({
        paneId: `bp-full-${i}`,
        folder: repo,
        openedBy: 'agent',
        partition: 'agent',
        ownerSessionId: ONE,
        name: 'busy',
        createdAt: i,
        lastActiveAt: i,
        seenHosts: new Set<string>(),
        flagged: null
      })
    }

    const res = await openArtifact({ id: made.page!.id, folder: repo }, r.deps)

    expect(res.ok).toBe(true)
    expect(r.created).toHaveLength(1)
    // It does not count toward the agent's limit.
    expect(r.registry.agentPanesIn(repo)).toHaveLength(MAX_AGENT_PANES_PER_FOLDER)
  })

  it('hands a walk back for the Walks list’s rule, with its owner', async () => {
    const made = await oneOfEach(repo)
    const r = rig()

    const res = await openArtifact({ id: made.walk!.id, folder: repo }, r.deps)

    expect(res).toEqual({
      ok: true,
      folder: repo,
      walk: { walkId: made.walk!.walk!.walkId, ownerSessionId: ONE, artifactId: made.walk!.id }
    })
    expect(r.sent).toHaveLength(0)
  })

  it('targets the folder asked from when the artifact’s worktree is not in the sidebar', async () => {
    const tree = worktree('feature-tree')
    sidebar.paths = [repo]
    const made = await oneOfEach(tree)
    const r = rig()

    const res = await openArtifact({ id: made.doc!.id, folder: repo }, r.deps)

    expect(res).toMatchObject({ ok: true, folder: repo })
    expect(r.sent[0]!.payload.worktreePath).toBe(repo)
  })

  it('refuses an id the repo does not have', async () => {
    const r = rig()
    expect(await openArtifact({ id: 'art-00000000', folder: repo }, r.deps)).toEqual({
      ok: false,
      error: 'NOT_FOUND'
    })
  })
})

describe('source preferred, snapshot as fallback', () => {
  const snapshotOf = (rec: ArtifactRecord): string =>
    join(createArtifactStore(repo).dir, rec.snapshot!)

  it('opens the source while it exists, and refreshes the snapshot first when it changed', async () => {
    const source = file(repo, '.harnu/out/notes.md', '# First\n')
    const rec = await record(repo, { file: source })
    writeFileSync(source, '# Second, and longer\n')
    const r = rig()

    await openArtifact({ id: rec.id, folder: repo }, r.deps)

    expect(r.sent[0]!.payload.filePath).toBe(source)
    expect(readFileSync(snapshotOf(rec), 'utf8')).toBe('# Second, and longer\n')
    const after = (await createArtifactStore(repo).read())[0]!
    expect(after.bytes).toBe('# Second, and longer\n'.length)
    // A reopen is not a publish.
    expect([after.rev, after.updatedAt]).toEqual([rec.rev, rec.updatedAt])
  })

  it('refreshes when only the mtime changed', async () => {
    const source = file(repo, '.harnu/out/notes.md', '# Same size\n')
    const rec = await record(repo, { file: source })
    writeFileSync(source, '# Swap size\n')
    const later = new Date(Date.parse(rec.sourceMtime!) + 60_000)
    fs.utimesSync(source, later, later)

    await openArtifact({ id: rec.id, folder: repo }, rig().deps)

    expect(readFileSync(snapshotOf(rec), 'utf8')).toBe('# Swap size\n')
  })

  it('refreshes when only the size changed', async () => {
    const source = file(repo, '.harnu/out/notes.md', '# Short\n')
    const then = new Date('2026-12-01T09:00:00.000Z')
    fs.utimesSync(source, then, then)
    const rec = await record(repo, { file: source })
    writeFileSync(source, '# Short, then longer\n')
    fs.utimesSync(source, then, then)

    await openArtifact({ id: rec.id, folder: repo }, rig().deps)

    expect(readFileSync(snapshotOf(rec), 'utf8')).toBe('# Short, then longer\n')
  })

  it('opens the snapshot of a removed worktree whose directory is still there', async () => {
    const tree = worktree('feature-tree')
    sidebar.paths = [repo, tree]
    const source = file(tree, '.harnu/out/notes.md', '# Kept\n')
    const rec = await record(tree, { file: source })
    // Git no longer lists it, and its files are left on disk.
    rmSync(join(repo, '.git/worktrees/feature-tree'), { recursive: true })
    writeFileSync(source, '# Changed after the removal\n')
    const r = rig()

    const res = await openArtifact({ id: rec.id, folder: repo }, r.deps)

    expect(res).toMatchObject({ ok: true, folder: repo })
    expect(r.sent[0]!.payload.filePath).toBe(snapshotOf(rec))
    expect(readFileSync(snapshotOf(rec), 'utf8')).toBe('# Kept\n')
  })

  it('opens the snapshot once the source is gone', async () => {
    const source = file(repo, '.harnu/out/notes.md', '# Kept\n')
    const rec = await record(repo, { file: source })
    unlinkSync(source)
    const r = rig()

    await openArtifact({ id: rec.id, folder: repo }, r.deps)

    expect(r.sent[0]!.payload.filePath).toBe(snapshotOf(rec))
    expect((await readMarkdownFile(snapshotOf(rec))).ok).toBe(true)
  })

  it.each([
    ['a link to a secret outside the known folders', 'outside/.env'],
    ['a link to a file no known folder holds', 'outside/notes.md']
  ])('keeps the old copy when the source became %s', async (_what, rel) => {
    const source = file(repo, '.harnu/out/notes.md', '# Kept\n')
    const rec = await record(repo, { file: source })
    const target = file(base, rel, 'TOKEN=not-for-the-store\n')
    unlinkSync(source)
    fs.symlinkSync(target, source)

    await openArtifact({ id: rec.id, folder: repo }, rig().deps)

    expect(readFileSync(snapshotOf(rec), 'utf8')).toBe('# Kept\n')
    expect((await createArtifactStore(repo).read())[0]!.bytes).toBe(rec.bytes)
  })

  it('gives Show in files and Copy path the file it would open', async () => {
    const source = file(repo, '.harnu/out/notes.md', '# Kept\n')
    const rec = await record(repo, { file: source })
    expect(await artifactFile({ id: rec.id, folder: repo })).toEqual({ ok: true, path: source })
    unlinkSync(source)
    expect(await artifactFile({ id: rec.id, folder: repo })).toEqual({
      ok: true,
      path: snapshotOf(rec)
    })
  })
})

describe('artifacts survive worktree cleanup and shelving', () => {
  /** Cleaned: git forgets the worktree. Shelved: the folder goes, git keeps the branch and may list it still. */
  const ways = {
    cleaned: (tree: string): void => git(repo, 'worktree', 'remove', '--force', tree),
    shelved: (tree: string): void => rmSync(tree, { recursive: true, force: true })
  }

  it.each(['cleaned', 'shelved'] as const)(
    'lists them and opens each file kind from the snapshot after a worktree is %s',
    async (way) => {
      const tree = worktree('feature-tree')
      const selected = worktree('other-tree')
      // The main checkout is out of the sidebar: the selected folder is a linked worktree.
      sidebar.paths = [selected, tree]
      const made = await oneOfEach(tree)
      ways[way](tree)
      sidebar.paths = [selected]

      const list = await listArtifacts({ folder: selected, scope: 'project' })
      for (const kind of ['doc', 'image', 'canvas', 'page'] as const) {
        const item = list.artifacts.find((a) => a.id === made[kind]!.id)
        expect(item?.worktree.removed, kind).toBe(true)
        const r = rig()
        const res = await openArtifact({ id: made[kind]!.id, folder: selected }, r.deps)
        expect(res, kind).toMatchObject({ ok: true, folder: selected })
        const snapshot = join(createArtifactStore(selected).dir, made[kind]!.snapshot!)
        if (kind === 'page') {
          expect(r.created).toHaveLength(1)
          expect(r.sent[0]!.payload.pageRoot).toBe(dirname(snapshot).split('/.harnu/out')[0])
          continue
        }
        expect(r.sent[0]!.payload.filePath, kind).toBe(snapshot)
        // The reader the pane uses accepts it, with the main checkout out of the sidebar.
        const read =
          kind === 'canvas' ? await readCanvasFile(snapshot) : await readMarkdownFile(snapshot)
        expect(read.ok, kind).toBe(true)
      }
    }
  )
})

describe('a reopened tab keeps its owner', () => {
  const TWO = 'bbbbbbbb-2222-4222-8222-222222222222'
  const LESSON =
    '# Retries\n\n```quiz\nq: Which one backs off?\n- [x] the second\n- [ ] the first\n```\n'
  let env: ShellEnv
  let api: Record<string, ReturnType<typeof vi.fn>>

  async function boot(worktrees: string[] = []): Promise<void> {
    vi.resetModules()
    const r = rig()
    let router: (command: string, payload: unknown) => unknown = () => ({})
    api = fakeApi({
      artifactsList: vi.fn(async ({ folder }: { folder: string }) =>
        listArtifacts({ folder, scope: 'project' })
      ),
      artifactsOpen: vi.fn(async (args: { id: string; folder: string }) =>
        openArtifact(args, {
          ...r.deps,
          dispatch: async (command, payload) => router(command, payload)
        })
      ),
      artifactsSeen: vi.fn(async ({ id, folder }: { id: string; folder: string }) =>
        createArtifactStore(folder).seen(id)
      ),
      markdownRead: vi.fn(async (path: string) => readMarkdownFile(path)),
      canvasRead: vi.fn(async (path: string, base?: string) => readCanvasFile(path, base)),
      adaptersGates: vi.fn(async () => ({ claude: { resume: true } })),
      walkList: vi.fn(async ({ folder }: { folder: string }) => ({
        ok: true,
        walks: await libraryList(createWalkStore(folder))
      })),
      walkLoad: vi.fn(async (a: { folder: string; walkId: string; runId: string }) =>
        loadWalk(createWalkService(a.folder), a)
      ),
      walkRerun: vi.fn(async ({ folder, walkId }: { folder: string; walkId: string }) =>
        rerunWalk(createWalkStore(folder), walkId)
      ),
      lessonDeliver: vi.fn(async () => ({ status: 'delivered' }))
    }) as typeof api
    resetShell(api)
    env = await bootShell({
      [repo]: [ONE, TWO],
      ...Object.fromEntries(worktrees.map((w) => [w, []]))
    })
    const { makeCommandRouter } = await import('../src/renderer/src/stores/command-router')
    const { buildDispatchActions } = await import('../src/renderer/src/stores/command-dispatch')
    router = makeCommandRouter(buildDispatchActions())
    env.sessions.select(TWO)
    await settle()
  }

  afterEach(() => env.wrapper.unmount())

  /** Click the index's row of `id` while another session is selected. */
  async function reopen(id: string): Promise<void> {
    const { useArtifactsStore } = await import('../src/renderer/src/stores/artifacts')
    const index = useArtifactsStore()
    await index.load(repo)
    const row = index.rowsFor(repo, ONE).find((x) => x.artifactId === id)!
    expect(row.tab).toBeNull()
    await index.open(repo, row)
    await settle(60)
  }

  async function ownedTabs() {
    const { artifactTabsOf } = await import('../src/renderer/src/lib/artifact-origin')
    return artifactTabsOf(env.tabs.everyLayout, ONE).map((a) => a.tab)
  }

  const icon = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-testid="artifact-owner"]')

  it.each(['doc', 'image', 'canvas', 'page', 'walk'])(
    'gives a reopened %s the record’s session: its owner, the seal’s count and the icon',
    async (kind) => {
      const made = await oneOfEach(repo)
      await boot()
      expect(await ownedTabs()).toHaveLength(0)

      await reopen(made[kind]!.id)

      const owned = await ownedTabs()
      expect(owned).toHaveLength(1)
      expect(owned[0]).toMatchObject({ ownerSessionId: ONE, artifactId: made[kind]!.id })
      expect(owned[0]!.openedAt).toBeGreaterThan(0)
      // It is on screen, focused, and says whose it is.
      expect(icon()?.dataset.state).toBe('other')
      expect(icon()?.getAttribute('aria-label')).toContain(`Session ${ONE}`)
    }
  )

  it('is the operator’s open: a tab in another worktree raises no agent badge', async () => {
    const tree = worktree('feature-tree')
    sidebar.paths = [repo, tree]
    const made = await oneOfEach(tree)
    await boot([tree])
    const bumped: string[] = []
    env.helpers.$subscribe(() => {
      if (env.helpers.unseenAgentPaneCount(tree) > 0) bumped.push(tree)
    })

    await reopen(made.doc!.id)

    expect((await ownedTabs()).map((t) => t.artifactId)).toEqual([made.doc!.id])
    expect(bumped).toEqual([])
  })

  it.each(['doc', 'page', 'walk'])(
    'shows a reopened %s beside the terminal, which stays on screen',
    async (kind) => {
      const made = await oneOfEach(repo)
      await boot()

      await reopen(made[kind]!.id)

      const layout = env.tabs.layoutOf(repo)
      const groups = Object.values(layout.groups)
      const tab = (await ownedTabs())[0]!
      const holds = groups.find((g) => g.tabOrder.includes(tab.id))!
      // Shown and focused in a group of its own: the terminal's group still shows the terminal.
      expect(holds.activeTabId).toBe(tab.id)
      expect(layout.activeGroupId).toBe(holds.id)
      expect(holds.tabOrder.map((id) => layout.tabs[id]!.kind)).not.toContain('session')
      expect(
        groups.some((g) => g !== holds && layout.tabs[g.activeTabId!]?.kind === 'session')
      ).toBe(true)
    }
  )

  it.each([
    ['its live run, over a run that ended before', ['start', 'end'], ['start'], false],
    ['its last run, as a past one', ['start', 'end'], [], true]
  ] as const)('reopens a walk on %s', async (_what, first, second, past) => {
    const made = await oneOfEach(repo)
    const walkId = made.walk!.walk!.walkId
    const service = createWalkService(repo)
    const press = async (runId: string, ops: readonly ('start' | 'end')[]): Promise<void> => {
      for (const op of ops) expect((await service.operate({ walkId, runId, op })).ok).toBe(true)
    }
    const run = async (): Promise<string> => {
      const res = await rerunWalk(createWalkStore(repo), walkId)
      if (!res.ok) throw new Error('no run')
      return res.runId
    }
    const one = await run()
    await press(one, first)
    let wanted = one
    if (second.length) {
      wanted = await run()
      expect(wanted).not.toBe(one)
      await press(wanted, second)
    }
    await boot()

    await reopen(made.walk!.id)

    const pane = env.helpers.byWorktree.get(repo)!.panes.find((p) => p.type === 'walk')!
    expect(pane.payload).toEqual({ walkId, runId: wanted, ...(past ? { past: true } : {}) })
  })

  it('counts it on the owner’s seal', async () => {
    const made = await oneOfEach(repo)
    await boot()
    await reopen(made.doc!.id)
    env.sessions.select(ONE)
    await settle(30)

    const count = document.querySelector(
      `[data-terminal-session="${ONE}"] [data-testid="terminal-seal-count"]`
    )
    expect(count?.textContent?.trim()).toBe('1')
  })

  it('sends an answer given in it to the owner, not to the selected session', async () => {
    const rec = await record(repo, { file: file(repo, '.harnu/out/lesson.md', LESSON) })
    await boot()
    await reopen(rec.id)

    document.querySelector<HTMLInputElement>('input[type="radio"]')!.click()
    await settle()
    ;[...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent!.trim() === 'Submit answers')!
      .click()
    await settle(60)

    expect(env.sessions.selectedId).toBe(TWO)
    expect(api.lessonDeliver).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: ONE, folder: repo })
    )
  })
})
