// @vitest-environment jsdom
/**
 * T3 — preview tabs through the pane store (spec `docs/specs/2026-12-04-preview-tabs/spec.md`): an Explorer single
 * click replaces the preview tab and its pane, a normal open of the previewed file keeps it, an edit keeps it, and an
 * agent's `open_file` never touches the preview.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { installPaneTabSync, pinPreviewTab } from '../src/renderer/src/lib/pane-tab-sync'
import { previewTabOf, type Tab } from '../src/renderer/src/lib/tab-layout'
import { __resetUnsavedDraftsForTests, setDraftDirty } from '../src/renderer/src/lib/unsaved-drafts'

const WT = '/repo/alpha'

beforeEach(() => {
  setActivePinia(createPinia())
  __resetUnsavedDraftsForTests()
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      helpersGet: vi.fn(async () => null),
      tabLayoutsGet: vi.fn(async () => null),
      tabLayoutsSet: vi.fn()
    },
    { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => () => {}) }
  )
  installPaneTabSync()
})
afterEach(() => __resetUnsavedDraftsForTests())

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function fileTabs(): Tab[] {
  return Object.values(useTabsStore().layoutOf(WT).tabs).filter((t) => t.kind === 'file')
}

function paneFiles(): string[] {
  return (useHelpersStore().byWorktree.get(WT)?.panes ?? []).map(
    (p) => (p as { filePath?: string }).filePath ?? ''
  )
}

async function ready(): Promise<ReturnType<typeof useHelpersStore>> {
  const helpers = useHelpersStore()
  await helpers.ensureLoaded(WT)
  return helpers
}

describe('preview tabs', () => {
  it('a second single click replaces the preview tab and closes its pane', async () => {
    const helpers = await ready()
    helpers.addMarkdownHelper(WT, `${WT}/a.md`, WT, { preview: true })
    await settle()
    helpers.addMarkdownHelper(WT, `${WT}/b.md`, WT, { preview: true })
    await settle()
    expect(fileTabs()).toHaveLength(1)
    expect(fileTabs()[0]).toMatchObject({ target: `${WT}/b.md`, preview: true })
    expect(paneFiles()).toEqual([`${WT}/b.md`])
  })

  it('a double click (a normal open of the previewed file) pins it', async () => {
    const helpers = await ready()
    helpers.addMarkdownHelper(WT, `${WT}/a.md`, WT, { preview: true })
    await settle()
    helpers.addMarkdownHelper(WT, `${WT}/a.md`, WT)
    await settle()
    expect(fileTabs()[0]!.preview).toBeUndefined()
    helpers.addMarkdownHelper(WT, `${WT}/b.md`, WT, { preview: true })
    await settle()
    expect(fileTabs().map((t) => t.target)).toEqual([`${WT}/a.md`, `${WT}/b.md`])
  })

  it('a double click on the tab pins it', async () => {
    const helpers = await ready()
    const id = helpers.addMarkdownHelper(WT, `${WT}/a.md`, WT, { preview: true })
    await settle()
    pinPreviewTab(WT, id)
    expect(useTabsStore().layoutOf(WT).tabs[id]!.preview).toBeUndefined()
  })

  it('the first unsaved edit pins it', async () => {
    const helpers = await ready()
    const id = helpers.addMarkdownHelper(WT, `${WT}/a.md`, WT, { preview: true })
    await settle()
    setDraftDirty({ paneId: id, filePath: `${WT}/a.md`, worktreePath: WT }, true)
    expect(useTabsStore().layoutOf(WT).tabs[id]!.preview).toBeUndefined()
    helpers.addMarkdownHelper(WT, `${WT}/b.md`, WT, { preview: true })
    await settle()
    expect(paneFiles()).toEqual([`${WT}/a.md`, `${WT}/b.md`])
  })

  it("an agent's file opens as a normal tab and leaves the preview alone", async () => {
    const helpers = await ready()
    helpers.addMarkdownHelper(WT, `${WT}/a.md`, WT, { preview: true })
    await settle()
    helpers.addMarkdownHelper(WT, `${WT}/report.md`, WT, { origin: 'agent', preview: true })
    await settle()
    const layout = useTabsStore().layoutOf(WT)
    const report = fileTabs().find((t) => t.target === `${WT}/report.md`)!
    expect(report.preview).toBeUndefined()
    const preview = Object.keys(layout.groups)
      .map((g) => previewTabOf(layout, g))
      .filter(Boolean)
    expect(preview.map((id) => layout.tabs[id!]!.target)).toEqual([`${WT}/a.md`])
  })

  it('a click in the Explorer previews beside it, so the Explorer stays on screen', async () => {
    const helpers = await ready()
    helpers.addExplorerHelper(WT, WT)
    await settle()
    const explorerGroup = useTabsStore().layoutOf(WT).activeGroupId
    helpers.addMarkdownHelper(WT, `${WT}/a.md`, WT, { preview: true })
    await settle()
    helpers.addMarkdownHelper(WT, `${WT}/b.md`, WT, { preview: true })
    await settle()
    const layout = useTabsStore().layoutOf(WT)
    expect(layout.activeGroupId).toBe(explorerGroup)
    const shown = layout.groups[explorerGroup]!.activeTabId!
    expect(layout.tabs[shown]!.kind).toBe('explorer')
    expect(fileTabs()).toHaveLength(1)
    expect(fileTabs()[0]).toMatchObject({ target: `${WT}/b.md`, preview: true })
    expect(paneFiles().filter(Boolean)).toEqual([`${WT}/b.md`])
  })
})
