// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import FolderMenu from '../src/renderer/src/components/FolderMenu.vue'
import EditorIcon from '../src/renderer/src/components/EditorIcon.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useSettingsStore } from '../src/renderer/src/stores/settings'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { resolveSpawnSpec } from '../src/renderer/src/components/spawn-spec'
import { i18n } from '@renderer/i18n'

/**
 * T581 — "Open in {editor}": its label follows the configured editor and each
 * preset has its own mark (AC-1, AC-2), a missing binary is a toast (AC-5) and a
 * terminal editor lands in a shell pane running the command (AC-3). Tabs shell
 * S-10 moved the action from the Topbar to the folder's right-click menu; the
 * mark still draws on the Folder View's editor action (`EditorIcon.vue`).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const folder: any = {
  path: '/repo/alpha',
  alias: 'alpha',
  expanded: true,
  gitBranch: 'main',
  sessions: []
}

const openInEditor = vi.fn()

/** The folder menu, open on the folder; its "Open in {editor}" row is `editorRow()`. */
async function mountMenu() {
  const wrapper = mount(FolderMenu, { attachTo: document.body, global: { plugins: [i18n] } })
  useUiStore().openFolderMenu({ projectPath: '/repo/alpha', x: 10, y: 10 })
  await flushPromises()
  return wrapper
}

function editorRow(): HTMLElement {
  const row = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) =>
    /^Open in /.test(b.textContent?.trim() ?? '')
  )
  if (!row) throw new Error('no "Open in …" row in the folder menu')
  return row
}

async function clickEditor(): Promise<void> {
  await mountMenu()
  editorRow().click()
  await flushPromises()
}

const mark = (editorId: string) =>
  mount(EditorIcon, { props: { editorId }, global: { plugins: [i18n] } })

beforeEach(() => {
  document.body.innerHTML = ''
  setActivePinia(createPinia())
  useSessionsStore().folders.splice(0, 1e6, folder)
  folder.sessions = []
  openInEditor.mockReset()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(window as any).api = {
    openPath: vi.fn(),
    openInEditor,
    githubPullsUrl: vi.fn().mockResolvedValue(null),
    shellOpenExternal: vi.fn()
  }
  useSessionsStore().selectFolder('/repo/alpha')
})

describe('editor action', () => {
  it('defaults to VS Code: its mark and the "Open in VS Code" label (AC-1)', async () => {
    await mountMenu()
    expect(editorRow().textContent?.trim()).toBe('Open in VS Code')
    const icon = mark('vscode')
    expect(icon.get('[data-test="editor-mark"]').attributes('data-editor')).toBe('vscode')
    expect(icon.get('path').attributes('d')?.length).toBeGreaterThan(20)
  })

  it('a different preset changes the label (AC-2)', async () => {
    await mountMenu()
    useSettingsStore().setEditor({ id: 'cursor' })
    await flushPromises()
    expect(editorRow().textContent?.trim()).toBe('Open in Cursor')
  })

  it('every preset renders its own mark', () => {
    const seen = new Set<string>()
    for (const id of ['vscode', 'cursor', 'zed', 'sublime', 'jetbrains', 'neovim', 'helix']) {
      seen.add(mark(id).get('[data-test="editor-mark"] path').attributes('d') ?? '')
    }
    expect(seen.size).toBe(7)
  })

  it('a custom editor keeps the generic <> icon and reads "Open in editor"', async () => {
    await mountMenu()
    useSettingsStore().setEditor({ id: 'custom', customCommand: 'foo {path}' })
    await flushPromises()
    expect(editorRow().textContent?.trim()).toBe('Open in editor')
    const icon = mark('custom')
    expect(icon.find('[data-test="editor-mark"]').exists()).toBe(false)
    expect(icon.find('[data-test="editor-mark-generic"]').exists()).toBe(true)
  })

  it('clicking launches the folder through the editor channel', async () => {
    openInEditor.mockResolvedValue({ ok: true, mode: 'gui' })
    await clickEditor()
    expect(openInEditor).toHaveBeenCalledWith('/repo/alpha')
  })
})

describe('failures and terminal mode', () => {
  it('a missing binary shows an actionable toast naming the command and the setting (AC-5)', async () => {
    openInEditor.mockResolvedValue({
      ok: false,
      code: 'not-found',
      name: 'Cursor',
      editorId: 'cursor',
      command: 'cursor',
      error: 'x'
    })
    await clickEditor()
    const toast = useUiStore().toasts[0]
    expect(toast.kind).toBe('danger')
    expect(toast.title).toBe("Couldn't open Cursor")
    expect(toast.description).toContain('`cursor` not found on PATH')
    expect(toast.description).toContain('Settings → General → Editor')
  })

  it('VS Code keeps its "Install code command" hint (AC-5)', async () => {
    openInEditor.mockResolvedValue({
      ok: false,
      code: 'not-found',
      name: 'VS Code',
      editorId: 'vscode',
      command: 'code',
      error: 'x'
    })
    await clickEditor()
    expect(useUiStore().toasts[0].description).toContain("Install 'code' command in PATH")
  })

  it('a terminal editor opens a shell pane running the command in the folder stack (AC-3)', async () => {
    openInEditor.mockResolvedValue({
      ok: true,
      mode: 'terminal',
      name: 'Neovim',
      cmd: 'nvim',
      args: ['/repo/alpha']
    })
    const sessions = useSessionsStore()
    const entry = {
      sessionId: 's1',
      fullPath: '/x/s1.jsonl',
      projectPath: '/repo/alpha',
      status: 'active'
    }
    // Through the store, so the push is reactive (the raw `folder` is not).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sessions.folders[0].sessions = [entry as any]
    sessions.select('s1')
    await clickEditor()
    const panes = useHelpersStore().byWorktree.get('/repo/alpha')?.panes ?? []
    expect(panes).toHaveLength(1)
    expect(panes[0]).toMatchObject({
      type: 'shell',
      cwd: '/repo/alpha',
      payload: { cmd: 'nvim', args: ['/repo/alpha'] }
    })
  })

  it('with only a folder selected, the terminal editor opens as a folder terminal (AC-3)', async () => {
    openInEditor.mockResolvedValue({
      ok: true,
      mode: 'terminal',
      name: 'Helix',
      cmd: 'hx',
      args: ['/repo/alpha']
    })
    await clickEditor()
    const term = folder.sessions.find((s: { isShellTerminal?: boolean }) => s.isShellTerminal)
    expect(term?.shellCommand).toEqual({ cmd: 'hx', args: ['/repo/alpha'] })
    expect(resolveSpawnSpec(term, term.sessionId)).toEqual({
      kind: 'shell',
      cmd: 'hx',
      args: ['/repo/alpha']
    })
  })
})
