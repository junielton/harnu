// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import FolderMenu from '../src/renderer/src/components/FolderMenu.vue'
import SessionMenu from '../src/renderer/src/components/SessionMenu.vue'
import RepoGroupHeader from '../src/renderer/src/components/RepoGroupHeader.vue'
import { useKeybindingsStore } from '../src/renderer/src/stores/keybindings'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { FolderEntry } from '../src/preload'

/**
 * T4 (spec `docs/specs/2026-12-04-folder-session-menu-cleanup/spec.md`, design.md §6 "Four menus, one job each"): the
 * folder menu's GROUPING, which the action tests do not pin. The target is the fullest case: a linked git worktree
 * with older and archived sessions, a parent folder set, sibling worktrees to pick from and no WORKTREE.md yet.
 */

const MAIN = '/repos/app'
const WT = '/repos/app-wt'
const SIB = '/repos/app-other'

function session(id: string, projectPath: string, modified: string) {
  return {
    sessionId: id,
    summary: id,
    firstPrompt: '',
    modified,
    status: 'idle',
    taskState: 'idle',
    fullPath: `/home/u/.claude/projects/x/${id}.jsonl`,
    resumable: true,
    projectPath
  }
}

const NOW = new Date().toISOString()
const OLD = '2020-01-01T00:00:00.000Z'

const DISK = [
  {
    path: MAIN,
    alias: 'app',
    gitBranch: 'main',
    repoId: 'R',
    isMainWorktree: true,
    sessions: [session('m1', MAIN, NOW)]
  },
  {
    path: WT,
    alias: 'app-wt',
    gitBranch: 'feat/x',
    repoId: 'R',
    isMainWorktree: false,
    sessions: [
      session('w1', WT, NOW),
      ...Array.from({ length: 12 }, (_, i) => session(`old-${i}`, WT, OLD)),
      session('w-arch', WT, NOW)
    ]
  },
  {
    path: SIB,
    alias: 'app-other',
    gitBranch: 'feat/y',
    repoId: 'R',
    isMainWorktree: false,
    sessions: [session('o1', SIB, NOW)]
  }
] as unknown as FolderEntry[]

let worktreeMdExists = false
// No adapter offers it by default, so the grouping tests see the menu without the row.
let keepLocal = { available: false, on: false, clients: [] as string[] }
let keepLocalResult: unknown = { ok: true }
const known: Record<string, unknown> = {
  foldersLoad: vi.fn(async () => DISK),
  userProjectsList: vi.fn(async () => ({
    projects: [{ path: WT, bornFrom: MAIN }],
    hiddenPaths: []
  })),
  orchestratorListArmed: vi.fn(async () => []),
  probeGit: vi.fn(async () => []),
  getPathForFile: vi.fn(() => null),
  worktreeMdProbe: vi.fn(async () => ({
    manifestPath: `${MAIN}/WORKTREE.md`,
    exists: worktreeMdExists,
    repoRoot: MAIN
  })),
  userProjectsListBornFromCandidates: vi.fn(async () => [{ path: SIB, alias: 'app-other' }]),
  githubPullsUrl: vi.fn(async () => null),
  userProjectsSetBornFrom: vi.fn(async () => undefined),
  artifactsKeepLocalRead: vi.fn(async () => keepLocal),
  artifactsKeepLocalSet: vi.fn(async () => keepLocalResult)
}

let wrapper: VueWrapper | null = null

beforeEach(async () => {
  setActivePinia(createPinia())
  localStorage.clear()
  worktreeMdExists = false
  keepLocal = { available: false, on: false, clients: [] }
  keepLocalResult = { ok: true }
  vi.mocked(known.artifactsKeepLocalRead as () => unknown).mockClear()
  vi.mocked(known.artifactsKeepLocalSet as () => unknown).mockClear()
  ;(window as unknown as { api: unknown }).api = new Proxy(known, {
    get: (target, key: string) => target[key] ?? vi.fn(async () => undefined)
  })
  const store = useSessionsStore()
  await store.reloadModel()
  store.archiveSession('w-arch')
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

async function openMenu(path = WT, groupKey?: string): Promise<void> {
  wrapper = mount(FolderMenu, { attachTo: document.body, global: { plugins: [i18n] } })
  useUiStore().openFolderMenu({ projectPath: path, x: 10, y: 10, groupKey } as never)
  await flushPromises()
}

/** The top level's rows in order, a divider as `|`. */
function topLevel(): string[] {
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  const out: string[] = []
  for (const el of menu.children) {
    if (el.getAttribute('role') === 'separator') out.push('|')
    else out.push((el as HTMLElement).dataset.menuItem ?? '?')
  }
  return out
}

/** Hover a top-level flyout row open and return its rows (a nested row by its own id). */
async function flyout(id: string): Promise<string[]> {
  document
    .querySelector<HTMLElement>(`[role="menu"] > [data-menu-item="${id}"]`)!
    .dispatchEvent(new MouseEvent('mouseenter'))
  await flushPromises()
  const el = document.querySelector<HTMLElement>(`[data-flyout="${id}"]`)!
  return [...el.children].map((c) => (c as HTMLElement).dataset.menuItem ?? '?')
}

const label = (id: string): string =>
  document
    .querySelector<HTMLElement>(`[data-menu-item="${id}"]`)
    ?.querySelector('.flex-1')
    ?.textContent?.trim() ?? ''

describe('folder menu grouping (T4)', () => {
  it('New session and the open actions on top, then views, settings flyouts, Hide, Remove worktree last', async () => {
    await openMenu()
    expect(topLevel()).toEqual([
      'new-session',
      'open-in-editor',
      'open-folder',
      'rename',
      'alias-from-branch',
      'show-hidden',
      '|',
      'roadmap',
      'notes-all',
      'modes',
      'subfolder',
      '|',
      'worktree',
      'agent-access',
      'folder-settings',
      '|',
      'hide',
      '|',
      'remove-worktree'
    ])
    expect(topLevel().filter((r) => r !== '|')).toHaveLength(15)
  })

  it('removed rows: no New terminal, Show older/archived, Notes, PR Stack, Walks, GitHub, top-level New worktree', async () => {
    await openMenu()
    const ids = topLevel()
    for (const gone of [
      'new-terminal',
      'toggle-older',
      'toggle-archived',
      'notes',
      'prStack',
      'walks',
      'github-pulls',
      'new-worktree'
    ]) {
      expect(ids, gone).not.toContain(gone)
    }
  })

  it('show hidden aggregates older and archived: one row reveals both, its revealed label hides both', async () => {
    const store = useSessionsStore()
    const folder = store.findFolderByPath(WT)!
    const n = store.olderSessionCount(folder) + store.archivedSessionCount(folder)
    expect(store.olderSessionCount(folder)).toBeGreaterThan(0)
    expect(store.archivedSessionCount(folder)).toBe(1)
    await openMenu()
    expect(label('show-hidden')).toBe(`Show hidden sessions (${n})`)
    document.querySelector<HTMLElement>('[data-menu-item="show-hidden"]')!.click()
    await flushPromises()
    expect(store.isOlderRevealed(WT)).toBe(true)
    expect(store.isArchivedRevealed(WT)).toBe(true)

    useUiStore().openFolderMenu({ projectPath: WT, x: 10, y: 10 })
    await flushPromises()
    expect(label('show-hidden')).toBe('Hide them again')
    document.querySelector<HTMLElement>('[data-menu-item="show-hidden"]')!.click()
    await flushPromises()
    expect(store.isOlderRevealed(WT)).toBe(false)
    expect(store.isArchivedRevealed(WT)).toBe(false)
  })

  it('show hidden keeps offering the group a chord left hidden, and counts only that group', async () => {
    const store = useSessionsStore()
    const folder = store.findFolderByPath(WT)!
    // `folder.toggleOlder` revealed the older ones alone; the archived one is still hidden.
    store.toggleRevealOlder(WT)
    expect(store.isOlderRevealed(WT)).toBe(true)
    expect(store.isArchivedRevealed(WT)).toBe(false)
    await openMenu()
    expect(label('show-hidden')).toBe(
      `Show hidden sessions (${store.archivedSessionCount(folder)})`
    )
    document.querySelector<HTMLElement>('[data-menu-item="show-hidden"]')!.click()
    await flushPromises()
    // It reveals what was hidden and leaves the older ones shown.
    expect(store.isOlderRevealed(WT)).toBe(true)
    expect(store.isArchivedRevealed(WT)).toBe(true)

    useUiStore().openFolderMenu({ projectPath: WT, x: 10, y: 10 })
    await flushPromises()
    expect(label('show-hidden')).toBe('Hide them again')
  })

  it('show hidden is absent with nothing to reveal and nothing revealed', async () => {
    await openMenu(SIB)
    expect(topLevel()).not.toContain('show-hidden')
  })

  it('agent access and folder settings hold their rows, none of them on the top level', async () => {
    await openMenu()
    expect(await flyout('agent-access')).toEqual([
      'agent-control',
      'orchestrator-default',
      'terminal-read',
      'browser-read',
      'trusted-hosts'
    ])
    expect(await flyout('folder-settings')).toEqual(['boot', 'project-memory', 'memory-location'])
    const top = topLevel()
    for (const id of ['agent-control', 'intercept', 'boot', 'project-memory', 'memory-location']) {
      expect(top, id).not.toContain(id)
    }
  })

  it('keep artifacts local row', async () => {
    const row = (): HTMLElement =>
      document.querySelector<HTMLElement>('[data-menu-item="keep-local"]')!
    const reopen = async (): Promise<string[]> => {
      wrapper?.unmount()
      document.body.innerHTML = ''
      useUiStore().closeFolderMenu()
      await openMenu()
      return flyout('agent-access')
    }

    // No adapter can block publishing: no row.
    expect(await reopen()).not.toContain('keep-local')

    // Off: beside "Block agent control", with the anatomy of the rows around it.
    keepLocal = { available: true, on: false, clients: ['Claude Code', 'Other CLI'] }
    expect((await reopen()).slice(0, 2)).toEqual(['agent-control', 'keep-local'])
    expect(known.artifactsKeepLocalRead).toHaveBeenLastCalledWith({ folder: WT })
    const sibling = document.querySelector<HTMLElement>('[data-menu-item="agent-control"]')!
    expect(label('keep-local')).toBe('Keep artifacts local')
    expect(row().className).toBe(sibling.className)
    expect(row().getAttribute('role')).toBe('menuitem')
    expect([...row().children].map((c) => c.tagName)).toEqual(
      [...sibling.children].map((c) => c.tagName)
    )
    // One sentence, naming what it stops and in which clients.
    expect(row().title).toBe(
      'Keeps this project’s artifacts on this machine by stopping Claude Code, Other CLI from publishing to the cloud.'
    )
    row().click()
    await flushPromises()
    expect(known.artifactsKeepLocalSet).toHaveBeenLastCalledWith({ folder: WT, on: true })
    expect(useUiStore().toasts).toEqual([])

    // On, as read from the files: the label flips, and a click removes it.
    keepLocal = { available: true, on: true, clients: ['Claude Code'] }
    await reopen()
    expect(label('keep-local')).toBe('Stop keeping artifacts local')
    row().click()
    await flushPromises()
    expect(known.artifactsKeepLocalSet).toHaveBeenLastCalledWith({ folder: WT, on: false })

    // A failure names what stopped it.
    keepLocal = { available: true, on: false, clients: ['Claude Code'] }
    for (const [result, words] of [
      [{ ok: false, reason: 'unreadable', paths: ['/repos/a/s.json'] }, 'nothing was changed'],
      [{ ok: false, reason: 'write-failed', paths: ['/repos/a', '/repos/b'] }, 'not blocked in']
    ] as const) {
      keepLocalResult = result
      await reopen()
      row().click()
      await flushPromises()
      const toast = useUiStore().toasts.at(-1)!
      expect(toast.kind).toBe('danger')
      expect(toast.description).toContain(words)
      for (const path of result.paths) expect(toast.description).toContain(path)
    }
  })

  // The menu stays mounted between two openings: the files may have changed under it.
  it('keep artifacts local is read again at every opening', async () => {
    keepLocal = { available: true, on: false, clients: ['Claude Code'] }
    await openMenu()
    await flyout('agent-access')
    expect(label('keep-local')).toBe('Keep artifacts local')

    useUiStore().closeFolderMenu()
    await flushPromises()
    keepLocal = { available: true, on: true, clients: ['Claude Code'] }
    useUiStore().openFolderMenu({ projectPath: WT, x: 10, y: 10 } as never)
    await flushPromises()
    await flyout('agent-access')
    expect(label('keep-local')).toBe('Stop keeping artifacts local')
    expect(known.artifactsKeepLocalRead).toHaveBeenCalledTimes(2)
  })

  it('auto-organize is in agent access on the main checkout only, keeping its label flip', async () => {
    await openMenu(MAIN)
    expect(await flyout('agent-access')).toContain('auto-organize')
    expect(label('auto-organize')).toBe(i18n.global.t('folderMenu.autoOrganizeOff'))
  })

  it('worktree holds New worktree, Create WORKTREE.md while missing, Ask an agent, Set parent ▸, Clear parent', async () => {
    await openMenu()
    expect(await flyout('worktree')).toEqual([
      'new-worktree',
      'worktree-md',
      'worktree-md-agent',
      'set-parent-folder',
      'clear-parent-folder'
    ])
    expect(label('worktree-md')).toBe('Create WORKTREE.md')
  })

  it('no row opens an existing WORKTREE.md', async () => {
    worktreeMdExists = true
    await openMenu()
    const rows = await flyout('worktree')
    expect(rows).not.toContain('worktree-md')
    expect(rows).toContain('worktree-md-agent')
    expect(document.body.textContent).not.toContain('Open WORKTREE.md')
  })

  it('worktree is not shown outside a git repo', async () => {
    const store = useSessionsStore()
    store.folders.push({ path: '/plain/notes', alias: 'notes', sessions: [] } as never)
    await openMenu('/plain/notes')
    expect(topLevel()).not.toContain('worktree')
    // Agent access then opens the block.
    const top = topLevel()
    expect(top[top.indexOf('agent-access') - 1]).toBe('|')
  })

  it('subfolder groups New subfolder and Open subfolder', async () => {
    await openMenu()
    expect(await flyout('subfolder')).toEqual(['new-folder', 'open-subfolder'])
  })
})

describe('New session on the folder menu', () => {
  const PLAIN = '/plain/notes'

  it.each([
    ['main checkout', MAIN],
    ['linked worktree', WT],
    ['plain non-git folder', PLAIN]
  ])('is the first row on a %s, above Open in editor, with the Plus icon', async (_, path) => {
    useSessionsStore().folders.push({ path: PLAIN, alias: 'notes', sessions: [] } as never)
    await openMenu(path)
    expect(topLevel().slice(0, 2)).toEqual(['new-session', 'open-in-editor'])
    expect(label('new-session')).toBe('New session')
    expect(document.querySelector('[data-menu-item="new-session"] .lucide-plus')).not.toBeNull()
  })

  it('is the first row on a repo group header', async () => {
    await openMenu(MAIN, useSessionsStore().sidebarTree.find((n) => n.group)!.group!.key)
    expect(topLevel().slice(0, 2)).toEqual(['new-session', 'open-in-editor'])
    expect(topLevel()).toContain('rename-repo')
  })

  const row = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-menu-item="new-session"]')!

  it.each([
    ['main checkout', MAIN],
    ['linked worktree', WT],
    ['plain non-git folder', PLAIN]
  ])(
    'opens the New session dialog on the %s, whatever folder is active, unfolded',
    async (_, path) => {
      const store = useSessionsStore()
      store.folders.push({ path: PLAIN, alias: 'notes', sessions: [] } as never)
      store.select('o1')
      store.findFolderByPath(path)!.expanded = false
      await openMenu(path)
      row().click()
      await flushPromises()
      const ui = useUiStore()
      expect(ui.dialog).toBe('newSession')
      expect(ui.newSessionPath).toBe(path)
      expect(ui.folderMenu.open).toBe(false)
      expect(store.findFolderByPath(path)!.expanded).toBe(true)
    }
  )

  it('targets the main checkout from a repo group header, even when a worktree sorts first', async () => {
    setActivePinia(createPinia())
    // Recent activity orders the checkouts: age the main one, so it is not simply the first member.
    const anHourAgo = new Date(Date.now() - 3_600_000).toISOString()
    vi.mocked(known.foldersLoad as () => Promise<FolderEntry[]>).mockResolvedValueOnce(
      DISK.map((f) =>
        f.path === MAIN ? ({ ...f, sessions: [session('m1', MAIN, anHourAgo)] } as never) : f
      )
    )
    const store = useSessionsStore()
    await store.reloadModel()
    const tree = store.sidebarTree.find((n) => n.group)!
    const header = mount(RepoGroupHeader, {
      props: { tree },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    wrapper = mount(FolderMenu, { attachTo: document.body, global: { plugins: [i18n] } })
    await header.find('[data-folder-head]').trigger('contextmenu')
    await flushPromises()
    row().click()
    await flushPromises()
    expect(useUiStore().newSessionPath).toBe(MAIN)
    header.unmount()
  })

  it('hints the current session.newInFolder binding, and nothing while it is unbound', async () => {
    const keybindings = useKeybindingsStore()
    await openMenu()
    expect(row().querySelector('[data-menu-shortcut]')).toBeNull()
    await keybindings.setBinding('session.newInFolder', 'Mod+Alt+J')
    await flushPromises()
    const hint = row().querySelector('[data-menu-shortcut]')?.textContent?.trim()
    expect(keybindings.chordLabel('session.newInFolder')).not.toBe('')
    expect(hint).toBe(keybindings.chordLabel('session.newInFolder'))
  })

  it('is where the keyboard starts: the arrows leave and return to it, and Enter runs it', async () => {
    await openMenu()
    const press = async (key: string): Promise<void> => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      await flushPromises()
    }
    expect(document.activeElement).toBe(row())
    await press('ArrowDown')
    expect(document.activeElement).not.toBe(row())
    await press('ArrowUp')
    expect(document.activeElement).toBe(row())
    await press('Enter')
    expect(useUiStore().dialog).toBe('newSession')
    expect(useUiStore().newSessionPath).toBe(WT)
  })
})

describe('the nested flyout (T4, design.md §6 "Submenu")', () => {
  // One key per task, as a person presses them: the menu's watchers run between presses.
  const key = async (k: string): Promise<void> => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
    await flushPromises()
  }

  it('Worktree ▸ Set parent folder ▸ opens with → and Enter, walks with ↑/↓, closes with ←, and picks', async () => {
    await openMenu()
    const top = [...document.querySelectorAll<HTMLElement>('[data-menu-index]')]
    const worktreeIndex = top.findIndex(
      (el) => el.parentElement?.getAttribute('data-menu-item') === 'worktree'
    )
    for (let i = 0; i < worktreeIndex; i++) await key('ArrowDown')
    await key('ArrowRight')
    await flushPromises()
    expect(document.querySelector('[data-flyout="worktree"]')).not.toBeNull()
    // Down to Set parent folder (the fourth row), then into its flyout.
    await key('ArrowDown')
    await key('ArrowDown')
    await key('ArrowDown')
    await key('Enter')
    await flushPromises()
    const sub = document.querySelector<HTMLElement>('[data-sub-flyout="set-parent-folder"]')
    expect(sub).not.toBeNull()
    expect(document.activeElement?.getAttribute('data-menu-item')).toBe(`parent-${SIB}`)
    // ← closes only the second level, back to its row.
    await key('ArrowLeft')
    await flushPromises()
    expect(document.querySelector('[data-sub-flyout="set-parent-folder"]')).toBeNull()
    expect(document.querySelector('[data-flyout="worktree"]')).not.toBeNull()
    await key('ArrowRight')
    await flushPromises()
    await key('Enter')
    await flushPromises()
    expect(window.api.userProjectsSetBornFrom).toHaveBeenCalledWith(WT, SIB)
    expect(useUiStore().folderMenu.open).toBe(false)
  })

  it('mirrors left when it does not fit at the right edge', async () => {
    const original = HTMLElement.prototype.getBoundingClientRect
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { value: 1100, configurable: true })
    // The first-level flyout ends 100px from the window's right edge; the second level is 200px wide.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      if (this.dataset.subFlyout) return { left: 0, right: 200, width: 200, height: 50 } as DOMRect
      if (this.dataset.flyout) return { left: 700, right: 1000, width: 300, height: 100 } as DOMRect
      return { left: 0, right: 200, top: 0, bottom: 0, width: 200, height: 0 } as DOMRect
    }
    try {
      await openMenu()
      await flyout('worktree')
      document
        .querySelector<HTMLElement>(
          '[data-flyout="worktree"] > [data-menu-item="set-parent-folder"]'
        )!
        .dispatchEvent(new MouseEvent('mouseenter'))
      await flushPromises()
      await flushPromises()
      const sub = document.querySelector<HTMLElement>('[data-sub-flyout="set-parent-folder"]')!
      expect(sub.style.right).toBe('100%')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original
      Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
    }
  })
})

describe('sidebar colour tags', () => {
  it.each([
    { kind: 'folder', id: MAIN },
    { kind: 'checkout', id: MAIN },
    { kind: 'checkout', id: WT },
    { kind: 'session', id: 'w1' }
  ] as const)('sets, changes, persists and clears a $kind tag for $id', async ({ kind, id }) => {
    const open = async (): Promise<void> => {
      const ui = useUiStore()
      if (kind === 'session') ui.openMenu({ sessionId: id, x: 10, y: 10 })
      else ui.openFolderMenu({ projectPath: id, tagKind: kind, x: 10, y: 10 })
      await flushPromises()
    }
    const mountMenu = (): void => {
      wrapper = mount(kind === 'session' ? SessionMenu : FolderMenu, {
        attachTo: document.body,
        global: { plugins: [i18n] }
      })
    }
    const swatch = (color: string): HTMLButtonElement => {
      const button = document.querySelector<HTMLButtonElement>(
        `[data-tag-options] button[aria-label="${color}"]`
      )
      expect(button, `menu has a ${color} swatch`).not.toBeNull()
      return button!
    }
    mountMenu()
    await open()
    expect(swatch('No tag').getAttribute('aria-pressed')).toBe('true')
    swatch('Red').click()
    await open()
    expect(swatch('Red').getAttribute('aria-pressed')).toBe('true')
    swatch('Blue').click()
    await flushPromises()

    wrapper?.unmount()
    setActivePinia(createPinia())
    await useSessionsStore().reloadModel()
    mountMenu()
    await open()
    expect(swatch('Blue').getAttribute('aria-pressed')).toBe('true')
    swatch('No tag').click()
    await open()
    expect(swatch('No tag').getAttribute('aria-pressed')).toBe('true')
  })
})
