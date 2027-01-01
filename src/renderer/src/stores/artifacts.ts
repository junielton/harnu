/**
 * The Artifacts index's data and actions (spec docs/specs/2026-12-30-artifacts, S-4; design.md §6 "Artifacts
 * index"): the records of the repo of each folder that shows a seal, the artifact tabs on screen, and what a row
 * does. It reads main again on `artifacts:changed`, never on a timer.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type { ArtifactListItem } from '../../../shared/artifacts'
import {
  indexRows,
  type IndexRow,
  type KindFilter,
  type TabFacts,
  type TabRef,
  artifactKind,
  artifactTabs,
  artifactTargetOf
} from '../lib/artifacts-view'
import { headerTitle } from '../lib/browser-pane'
import { ensurePanes, isTabSeen, markKey, seenTick, unseenAgentTabList } from '../lib/pane-tab-sync'
import { sessionTitle } from '../lib/session-label'
import { closeTab } from '../lib/tab-layout'
import { paneTabText } from '../lib/tab-view'
import { walkOpenTarget, walkRunToOpen } from '../lib/walk-library'
import { i18n } from '../i18n'
import { useBrowserStore } from './browser'
import { useHelpersStore } from './helpers'
import { useSessionsStore } from './sessions'
import { useTabsStore } from './tabs'
import { useUiStore } from './ui'
import { useWalkStore } from './walk'

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** Whether the index shows its preview, kept on this machine. */
const PREVIEW_KEY = 'om2tab.artifacts.preview'

/** What the open popover shows. It lives here so a rebuilt terminal shows the popover as it was. */
export interface IndexView {
  sessionId: string
  scope: 'session' | 'project'
  kind: KindFilter
  query: string
  groupBy: 'session' | 'day'
  /** The frozen height, or `null` while it follows the content. */
  height: number | null
  highlighted: string | null
  /** The row that takes the focus when the popover is drawn; else the search does. */
  focusRow: string | null
}

export const useArtifactsStore = defineStore('artifacts', () => {
  const sessions = useSessionsStore()
  const tabs = useTabsStore()

  /** The repo's records, as listed from each folder a seal stands on. */
  const byFolder = ref(new Map<string, ArtifactListItem[]>())
  const asked = new Map<string, number>()
  /** Records already reported as seen, so a tab on screen is told to main once. */
  const reported = new Set<string>()

  async function load(folder: string): Promise<void> {
    const ticket = (asked.get(folder) ?? 0) + 1
    asked.set(folder, ticket)
    const list = await window.api.artifactsList?.({ folder })
    if (asked.get(folder) !== ticket || !list?.artifacts) return
    byFolder.value = new Map(byFolder.value).set(folder, list.artifacts)
  }

  /** List a folder's records once; the changed event keeps them after that. */
  function watchFolder(folder: string): void {
    if (!asked.has(folder)) void load(folder)
  }

  const recordsOf = (folder: string): ArtifactListItem[] => byFolder.value.get(folder) ?? []

  const previewOn = ref(localStorage.getItem(PREVIEW_KEY) === '1')
  function togglePreview(): void {
    previewOn.value = !previewOn.value
    localStorage.setItem(PREVIEW_KEY, previewOn.value ? '1' : '0')
  }
  /** How many times main said each record changed, so an open preview asks for it again. */
  const changes = ref<Record<string, number>>({})
  const loadPreview = (
    folder: string,
    id: string
  ): ReturnType<typeof window.api.artifactsPreview> => window.api.artifactsPreview({ folder, id })

  const listening = window.api.onArtifactsChanged?.((change) => {
    changes.value = { ...changes.value, [change.id]: (changes.value[change.id] ?? 0) + 1 }
    // A still picture is no part of the listing.
    if (change.reason === 'picture') return
    // A re-publish is new again: tell main about it again if it is on screen.
    if (change.reason === 'recorded') {
      reported.delete(change.id)
      reportSeen()
    }
    for (const folder of asked.keys()) void load(folder)
  })

  function markSeen(folder: string, id: string): void {
    reported.add(id)
    void window.api.artifactsSeen?.({ folder, id })
  }

  /** Every tab with a record that is on screen in a window the operator looks at. */
  function reportSeen(): void {
    for (const [folder, layout] of Object.entries(tabs.layouts)) {
      for (const tab of Object.values(layout.tabs)) {
        if (tab.artifactId && !reported.has(tab.artifactId) && isTabSeen(markKey(folder, tab.id))) {
          markSeen(folder, tab.artifactId)
        }
      }
    }
  }
  watch(
    () => [seenTick.value, tabs.layouts],
    () => reportSeen(),
    { deep: true }
  )

  /* ---- Tabs as the index reads them -------------------------------------------------------------- */

  function tabFacts(): TabFacts[] {
    const t = i18n.global.t
    const browser = useBrowserStore()
    const layouts = tabs.everyLayout
    const unseen = new Set(unseenAgentTabList(Object.keys(layouts)).map((u) => u.tabId))
    return artifactTabs(layouts).map(({ folder, layout, tab }) => {
      const state = tab.kind === 'browser' ? browser.states[tab.id] : undefined
      const page = typeof tab.payload?.pagePath === 'string' ? tab.payload.pagePath : null
      const file = page ?? (tab.kind === 'file' || tab.kind === 'canvas' ? tab.target : null)
      return {
        folder,
        tabId: tab.id,
        owner: tab.ownerSessionId ?? null,
        artifactId: tab.artifactId ?? null,
        kind: artifactKind(tab),
        name: paneTabText(tab, layout, (k, v) => t(k, v ?? {}), state ? headerTitle(state) : null)
          .title,
        fileName: file ? baseName(file) : null,
        openedAt: tab.openedAt ?? null,
        unseen: unseen.has(tab.id),
        site: artifactTargetOf(tab)?.type === 'site'
      }
    })
  }

  const repoOf = (folder: string): string =>
    sessions.folders.find((f) => f.path === folder)?.repoId ?? folder

  /**
   * The index's rows as asked from `folder` by `sessionId`: the repo's records, and the artifact tabs that show
   * one of them, sit in a folder of this repo, or are this session's.
   */
  function rowsFor(folder: string, sessionId: string): IndexRow[] {
    const records = recordsOf(folder)
    const known = new Set(records.map((r) => r.id))
    const repo = repoOf(folder)
    const facts = tabFacts().filter(
      (f) =>
        (f.artifactId && known.has(f.artifactId)) ||
        f.owner === sessionId ||
        repoOf(f.folder) === repo
    )
    const counted = new Set(facts.map((f) => `${f.folder}\0${f.tabId}`))
    const others = new Map<string, TabRef>()
    for (const [at, layout] of Object.entries(tabs.everyLayout)) {
      for (const tab of Object.values(layout.tabs)) {
        if (tab.artifactId && !counted.has(`${at}\0${tab.id}`)) {
          others.set(tab.artifactId, { folder: at, tabId: tab.id })
        }
      }
    }
    return indexRows(records, facts, others)
  }

  /** The name of a session the sidebar still lists, else `null`. */
  const liveName = (id: string): string | null => {
    const session = sessions.findSessionById(id)
    if (!session) return null
    return sessionTitle(session, sessions.allSessions, i18n.global.t) || null
  }

  /* ---- The popover ------------------------------------------------------------------------------- */

  const view = ref<IndexView | null>(null)
  /** How many seals each session has drawn. */
  const seals = new Map<string, number>()

  /**
   * It opens on Session every time, and reads the records again: a worktree can be removed with no event. What is
   * already known stays on screen until the answer comes.
   */
  function openIndex(sessionId: string): void {
    for (const folder of asked.keys()) void load(folder)
    view.value = {
      sessionId,
      scope: 'session',
      kind: 'all',
      query: '',
      groupBy: 'session',
      height: null,
      highlighted: null,
      focusRow: null
    }
  }

  function closeIndex(): void {
    view.value = null
  }

  /**
   * A seal was drawn; call the result when it goes. The popover closes once its session has no seal left, which a
   * terminal rebuilt in place does not count as.
   */
  function sealDrawn(sessionId: string): () => void {
    seals.set(sessionId, (seals.get(sessionId) ?? 0) + 1)
    return () => {
      seals.set(sessionId, seals.get(sessionId)! - 1)
      void nextTick(() => {
        if (!seals.get(sessionId) && view.value?.sessionId === sessionId) closeIndex()
      })
    }
  }

  /* ---- What a row does --------------------------------------------------------------------------- */

  const failed = (title: string): void => {
    useUiStore().pushToast({ kind: 'danger', title: i18n.global.t(title) })
  }

  /** Bring a tab on screen and focus it: an operator's action. */
  async function show({ folder, tabId }: TabRef): Promise<void> {
    // Loaded on the click: tab-sync reaches the terminal (xterm), which the sidebar's imports must not.
    const { folderOnScreen, focusTabOf, jumpToAgentTab } = await import('../lib/tab-sync')
    await tabs.load(folder)
    if (folder === folderOnScreen(sessions)) focusTabOf(folder, tabId)
    else jumpToAgentTab(folder, tabId)
  }

  async function openWalk(
    folder: string,
    walk: { walkId: string; ownerSessionId: string | null; artifactId: string }
  ): Promise<void> {
    const list = await window.api.walkList({ folder })
    const entry = list.ok ? list.walks.find((w) => w.walkId === walk.walkId) : undefined
    const run =
      entry &&
      (await walkRunToOpen(walk.walkId, walkOpenTarget(entry), (id) =>
        useWalkStore().rerun(folder, id)
      ))
    if (!run) return failed('artifactsIndex.openFailed')
    await ensurePanes(folder)
    const paneId = useHelpersStore().addWalkHelper(folder, run.walkId, run.runId, {
      past: run.past,
      reopen: { sessionId: walk.ownerSessionId, artifactId: walk.artifactId }
    })
    await show({ folder, tabId: paneId })
  }

  /** Show the tab of an open artifact, or reopen a closed one. `folder` is the seal's session's. */
  async function open(folder: string, row: IndexRow): Promise<void> {
    const at = row.tab ?? row.shownIn
    if (row.artifactId) markSeen(folder, row.artifactId)
    if (at) return show(at)
    if (!row.artifactId) return
    const res = await window.api.artifactsOpen({ id: row.artifactId, folder })
    if (!res.ok) return failed('artifactsIndex.openFailed')
    if ('walk' in res) return openWalk(res.folder, res.walk)
    await ensurePanes(res.folder)
    await show({ folder: res.folder, tabId: res.paneId })
  }

  /** The loaded tabs that show the record. */
  function tabsOf(id: string): TabRef[] {
    return Object.entries(tabs.everyLayout).flatMap(([folder, layout]) =>
      Object.values(layout.tabs)
        .filter((t) => t.artifactId === id)
        .map((t) => ({ folder, tabId: t.id }))
    )
  }

  /** Its open tab holds edits that are not saved: Remove asks first. */
  function isUnsaved(row: IndexRow): boolean {
    const helpers = useHelpersStore()
    return (
      !!row.artifactId &&
      tabsOf(row.artifactId).some((t) => helpers.isPaneUnsaved(t.folder, { paneId: t.tabId }))
    )
  }

  /**
   * Move the artifact to the trash, then close its tab. Nothing closes when nothing was removed. The caller has
   * already asked about unsaved edits.
   */
  async function remove(folder: string, row: IndexRow): Promise<boolean> {
    const id = row.artifactId
    if (!id) return false
    const shown = tabsOf(id)
    const res = await window.api.artifactsRemove({ folder, id })
    if (!res.ok) {
      failed('artifactsIndex.removeFailed')
      return false
    }
    const helpers = useHelpersStore()
    for (const at of shown) {
      await ensurePanes(at.folder)
      const pane = helpers.byWorktree.get(at.folder)?.panes.find((p) => p.id === at.tabId)
      if (!pane) tabs.update(at.folder, (l) => closeTab(l, at.tabId))
      else {
        if (pane.type === 'browser') useBrowserStore().forget(at.tabId)
        helpers.removeHelper(at.folder, at.tabId)
      }
    }
    await load(folder)
    return true
  }

  /** The file Show in files and Copy path act on: an unrecorded row has none. */
  async function fileOf(folder: string, row: IndexRow): Promise<string | null> {
    if (!row.artifactId) return null
    const res = await window.api.artifactsFile({ folder, id: row.artifactId })
    if (res.ok) return res.path
    failed('artifactsIndex.fileGone')
    return null
  }

  async function showInFiles(folder: string, row: IndexRow): Promise<void> {
    const path = await fileOf(folder, row)
    if (path) await window.api.showItemInFolder(path)
  }

  async function copyPath(folder: string, row: IndexRow): Promise<void> {
    const path = await fileOf(folder, row)
    if (path) await navigator.clipboard.writeText(path)
  }

  return {
    listening: computed(() => !!listening),
    view,
    openIndex,
    closeIndex,
    sealDrawn,
    watchFolder,
    load,
    recordsOf,
    rowsFor,
    liveName,
    open,
    show,
    remove,
    isUnsaved,
    showInFiles,
    copyPath,
    previewOn,
    togglePreview,
    changes,
    loadPreview
  }
})
