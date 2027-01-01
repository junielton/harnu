/**
 * The side panes and the tab layouts, kept in step (tabs shell S-6, spec "Tabs" and "Saved layout", ADR 0027).
 *
 * - The helpers store keeps the panes; every pane is a tab of its folder's layout with the pane's id. A pane opened
 *   by the operator gets the focus in the active group (a Review companion beside it). One opened by an agent is
 *   placed by `agent-tabs.ts` (S-7): never the focus, never the active group, never over what a group shows; marked.
 * - A folder's panes come from its layout: the first load imports the old `helpers.json` panes once (only when that
 *   file was read), drops what never comes back after a restart, and rebuilds the panes from the tabs.
 * - Closing a pane tab is closing the pane: its own close runs (a dirty file asks first), then the tab goes.
 * - A session tab follows its session from a synthetic id to the real one.
 */
import { nextTick, ref, shallowReactive, watch, type WatchStopHandle } from 'vue'
import { i18n } from '../i18n'
import { useHelpersStore, type AnyHelperPane, type PaneListener } from '../stores/helpers'
import { useSessionsStore } from '../stores/sessions'
import { useArtifactsStore } from '../stores/artifacts'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import { useBrowserStore } from '../stores/browser'
import { closeRegion, hasFocusRegionClose } from '../composables/useTerminalFocus'
import { isDraftDirty, onDraftDirty } from './unsaved-drafts'
import {
  closeTab,
  findTabByTarget,
  focusTab,
  openExplorerPreview,
  openTab,
  pinTab,
  rekeyTabOwners,
  setTabArtifact,
  setTabOwner,
  type TabInput,
  type TabLayout
} from './tab-layout'
import { hostIdFor } from './tab-groups'
import { placeAgentTab } from './agent-tabs'
import { folderViewOnScreen } from './folder-view-hold'
import type { ArtifactMatchAsk } from '../../../shared/artifacts'
import {
  artifactAskOf,
  dropTransientTabs,
  isPaneTab,
  openBeside,
  paneOfTab,
  retargetSessionTab,
  tabOfPane
} from './pane-tabs'
import { floatGapPx } from './float-gap'
import { giveKeyboardBack } from './code-editor/give-keyboard-back'

/* ---- Group bodies: where the pane layer teleports each pane ------------------------------------------------- */

/** The body element of each mounted tab group, by host id (`tabs:<folder>#<groupId>`). */
const bodies = shallowReactive(new Map<string, HTMLElement>())

export function registerTabBody(folder: string, groupId: string, el: HTMLElement): () => void {
  const key = hostIdFor(folder, groupId)
  bodies.set(key, el)
  return () => {
    if (bodies.get(key) === el) bodies.delete(key)
  }
}

export function tabBodyOf(folder: string, groupId: string): HTMLElement | null {
  return bodies.get(hostIdFor(folder, groupId)) ?? null
}

/* ---- The "new" mark of agent tabs (tabs shell S-7, spec "Opened by an agent") ------------------------------- */

/** Tabs an agent opened or wrote to that the operator has not seen since. */
export const unseenAgentTabs = ref<ReadonlySet<string>>(new Set())

/**
 * The openings that wait for their shine (spec tab-attention S-1): an agent opening a tab that was not unseen and is not
 * the one a group shows. The strip that shows it takes it when the shine starts (`takeShine`), so a shine cut short is
 * not played again. A tab seen, closed or made active first drops out and never shines.
 */
export const shineWaiting = ref<ReadonlySet<string>>(new Set())

function setShineWaiting(id: string, on: boolean): boolean {
  if (shineWaiting.value.has(id) === on) return false
  const next = new Set(shineWaiting.value)
  if (on) next.add(id)
  else next.delete(id)
  shineWaiting.value = next
  return true
}

/** Start `id`'s shine: true when its opening was waiting for one. */
export function takeShine(id: string): boolean {
  return setShineWaiting(id, false)
}

/**
 * The key a tab's mark is kept under. A pane tab's id is unique; a session tab's (`t-<n>`) is minted per folder, so its
 * mark carries the folder too: without it, one folder's `t-2` would light another's.
 */
export function markKey(folder: string, tabId: string): string {
  const session = useTabsStore().layouts[folder]?.tabs[tabId]?.kind === 'session'
  return session ? `${folder}\n${tabId}` : tabId
}

/** The folder and tab id of a session tab's key; `null` for a pane tab's id. */
function sessionMark(key: string): { folder: string; tabId: string } | null {
  const cut = key.lastIndexOf('\n')
  return cut < 0 ? null : { folder: key.slice(0, cut), tabId: key.slice(cut + 1) }
}

/** When each marked tab got its mark (wall clock for its age, a counter for the order: two marks can share a ms). */
const markedAt = ref<ReadonlyMap<string, { at: number; seq: number }>>(new Map())
let markSeq = 0

function markUnseen(id: string, on: boolean): void {
  if (!on) setShineWaiting(id, false)
  const has = unseenAgentTabs.value.has(id)
  if (has === on) return
  const next = new Set(unseenAgentTabs.value)
  const stamps = new Map(markedAt.value)
  if (on) {
    next.add(id)
    stamps.set(id, { at: Date.now(), seq: ++markSeq })
  } else {
    next.delete(id)
    stamps.delete(id)
  }
  unseenAgentTabs.value = next
  markedAt.value = stamps
}

/** A tab of a folder that carries the "new" mark, with when it got it. */
export interface UnseenAgentTab {
  folder: string
  tabId: string
  /** Epoch ms of the mark: its age is `now - at`. */
  at: number
}

/**
 * The tabs with the "new" mark across `folders` (the checkouts of one repo group), newest first. This is the one set
 * the strips' dots and the sidebar badge both read, so their count is the same at every moment. A mark whose tab is
 * not in a loaded layout (closed, or its folder not read yet) is not listed.
 */
export function unseenAgentTabList(folders: readonly string[]): UnseenAgentTab[] {
  const layouts = useTabsStore().layouts
  const listed: Array<UnseenAgentTab & { seq: number }> = []
  for (const key of unseenAgentTabs.value) {
    const stamp = markedAt.value.get(key)
    const own = sessionMark(key)
    const tabId = own?.tabId ?? key
    const folder = folders.find((f) => (!own || f === own.folder) && !!layouts[f]?.tabs[tabId])
    if (folder && stamp) listed.push({ folder, tabId, at: stamp.at, seq: stamp.seq })
  }
  return listed
    .sort((a, b) => b.seq - a.seq)
    .map(({ folder, tabId, at }) => ({ folder, tabId, at }))
}

/** The operator showed `tabId`: its mark goes. */
export function markTabSeen(tabId: string): void {
  markUnseen(tabId, false)
}

/** Moves when what the operator can see may have changed: what the Artifacts index marks as seen reads it. */
export const seenTick = ref(0)

/** What each mounted group shows with nothing over it, by host id: the tabs the operator sees while the window looks. */
const seenByGroup = new Map<string, string>()

/**
 * Whether the operator can see the window: it has the focus and is not hidden (spec "The focused session": seen only
 * "while the window has the focus"). Kept by the window's own focus, blur and visibility events, so a window that never
 * reported a blur counts as looked at. A page of a browser tab taking the keyboard blurs the window too: the marks then
 * wait until the operator is back in Harnu's own chrome, which errs on the side of a mark.
 */
let windowFocused = true

function windowLooks(): boolean {
  if (!windowFocused) return false
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

/**
 * {@link windowLooks}, for whoever has to hear it change (a strip waiting to shine). It turns true only after the tabs
 * on show are marked seen, so those drop their shine and only the others play.
 */
export const windowOnView = ref(true)

/** The window came back: every tab a group shows uncovered is seen now. */
function windowBack(): void {
  if (windowLooks()) for (const id of seenByGroup.values()) markTabSeen(id)
  windowOnView.value = windowLooks()
  seenTick.value++
}

let windowWatched = false

function watchWindow(): void {
  if (windowWatched || typeof window === 'undefined' || typeof document === 'undefined') return
  windowWatched = true
  window.addEventListener('focus', () => {
    windowFocused = true
    windowBack()
  })
  window.addEventListener('blur', () => {
    windowFocused = false
    windowOnView.value = false
  })
  document.addEventListener('visibilitychange', windowBack)
  windowOnView.value = windowLooks()
}

/**
 * A group of the folder on screen reports the tab it shows uncovered (`null`: it is covered, or gone). That tab is
 * seen, and its mark goes, when the window looks; otherwise when the window comes back.
 */
export function reportShownTab(folder: string, groupId: string, tabId: string | null): void {
  const key = hostIdFor(folder, groupId)
  if (tabId === null) {
    seenByGroup.delete(key)
    return
  }
  const mark = markKey(folder, tabId)
  seenByGroup.set(key, mark)
  if (windowLooks()) markTabSeen(mark)
  seenTick.value++
}

/** Whether a group shows `tabId` uncovered right now, in a window the operator can see. */
export function isTabSeen(tabId: string): boolean {
  if (!windowLooks()) return false
  for (const id of seenByGroup.values()) if (id === tabId) return true
  return false
}

/** Mark `tabId` unless the operator sees it now. */
function markUnlessSeen(tabId: string): void {
  if (!isTabSeen(tabId)) markUnseen(tabId, true)
}

/**
 * An agent opened `tabId`: marked unless seen, and, when that is a new mark on a tab no group shows, it waits for its
 * shine. A tab still unseen had its opening already, so an agent that opens it ten times gets one shine.
 */
function markOpening(folder: string, tabId: string): void {
  const key = markKey(folder, tabId)
  if (unseenAgentTabs.value.has(key)) return
  markUnlessSeen(key)
  if (unseenAgentTabs.value.has(key) && !isShown(folder, tabId)) setShineWaiting(key, true)
}

/** An agent wrote to `tabId` (typed in a terminal, drove a browser): marked unless seen. Unknown ids are ignored. */
export function markAgentWrite(tabId: string): void {
  const layouts = useTabsStore().layouts
  if (!Object.values(layouts).some((l) => !!l.tabs[tabId])) return
  markUnlessSeen(tabId)
}

/* ---- Loading a folder's panes ------------------------------------------------------------------------------- */

const ready = new Map<string, Promise<boolean>>()

async function loadPanes(folder: string): Promise<boolean> {
  const tabs = useTabsStore()
  try {
    await tabs.load(folder)
  } catch {
    // A layout that cannot be read is never written over: no pane tab is added until it can be.
    ready.delete(folder)
    return false
  }
  try {
    await tabs.importHelperPanes(folder)
  } catch {
    /* not imported this time; the folder stays unmarked */
  }
  tabs.update(folder, dropTransientTabs, { restore: true })
  const layout = tabs.layoutOf(folder)
  const panes = Object.values(layout.tabs)
    .filter(isPaneTab)
    .map((t) => paneOfTab(t, folder))
    .filter((p): p is AnyHelperPane => p !== null)
  useHelpersStore().restorePanes(folder, panes)
  // Not waited for: a tab is usable without its record's id.
  void matchArtifacts(folder)
  return true
}

/** The tabs with no artifact id (saved before it, or whose recording failed) are matched by their source. */
async function matchArtifacts(folder: string): Promise<void> {
  const tabs = useTabsStore()
  const asks = Object.values(tabs.layoutOf(folder).tabs)
    .map((t) => artifactAskOf(t, folder))
    .filter((a): a is ArtifactMatchAsk => a !== null)
  if (asks.length === 0) return
  try {
    const found = await window.api.artifactsMatch?.({ folder, tabs: asks })
    for (const [tabId, artifactId] of Object.entries(found ?? {})) {
      tabs.update(folder, (l) => setTabArtifact(l, tabId, artifactId))
    }
  } catch {
    /* a tab without its record's id is usable, and is asked about again next run */
  }
}

/** Load `folder`'s layout and rebuild its panes from it, once per run. Resolves `false` when it could not be read. */
export function ensurePanes(folder: string): Promise<boolean> {
  let p = ready.get(folder)
  if (!p) {
    p = loadPanes(folder)
    ready.set(folder, p)
  }
  return p
}

/** Run `op` on `folder`'s layout once its panes are loaded; dropped when the layout cannot be read. */
function whenReady(folder: string, op: () => void): void {
  void ensurePanes(folder).then((ok) => {
    if (ok) op()
  })
}

/* ---- Placing an agent's tab -------------------------------------------------------------------------------- */

/**
 * Run `change` and give the keyboard back to the element that had it, when the change took it away (tabs shell S-7):
 * an agent's tab that splits the only group re-renders the group the operator types in, which moves its terminal or
 * pane in the DOM. Vue patches in microtasks and a key arrives in a task of its own, so no key falls between the two.
 */
function keepFocus(change: () => void): void {
  const doc = typeof document === 'undefined' ? null : document
  const had = doc?.activeElement as HTMLElement | null | undefined
  change()
  if (!doc || !had || had === doc.body) return
  const giveBack = (): void => {
    const now = doc.activeElement
    if (now !== had && (now === null || now === doc.body) && had.isConnected) {
      giveKeyboardBack(had)
    }
  }
  void nextTick(giveBack)
    .then(() => nextTick(giveBack))
    .then(() => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(giveBack)
    })
}

/** Put an agent's tab where `agent-tabs.ts` says, in `folder`'s layout (loaded). */
/** The size of a group on screen, or `undefined` when it is not mounted (its folder is not on screen). */
function roomOf(folder: string, groupId: string): { width: number; height: number } | undefined {
  const group = tabBodyOf(folder, groupId)?.closest<HTMLElement>('[data-group-id]')
  if (!group) return undefined
  const box = group.getBoundingClientRect()
  // The two halves share the group's width less the gap between them.
  return box.width > 0 ? { width: box.width - floatGapPx(), height: box.height } : undefined
}

function placeForAgent(folder: string, input: TabInput): void {
  const tabs = useTabsStore()
  // The Folder View on screen stays there: the tab joins the layout behind it (the operator's next click shows it).
  if (folderViewOnScreen(folder)) tabs.holdFolderView(folder)
  keepFocus(() => {
    tabs.update(folder, (l) =>
      placeAgentTab(l, input, tabs.recentGroupsOf(folder), roomOf(folder, l.activeGroupId))
    )
  })
}

/* ---- Preview tabs (T3) ------------------------------------------------------------------------------------- */

/**
 * Open `input` as a preview tab: in the active group, or beside the Explorer when the active group shows it
 * ({@link openExplorerPreview}). The file the replaced preview showed goes with its pane; one holding an unsaved edit
 * (an edit pins it, so only in a race) is pinned first and stays.
 */
function openPreview(folder: string, input: TabInput): void {
  const tabs = useTabsStore()
  const recent = tabs.recentGroupsOf(folder)
  const before = tabs.layoutOf(folder)
  const trial = openExplorerPreview(before, input, recent)
  const gone = Object.keys(before.tabs).filter((id) => before.tabs[id]!.preview && !trial.tabs[id])
  for (const id of gone) if (isDraftDirty(id)) tabs.update(folder, (l) => pinTab(l, id))
  let after = before
  keepFocus(() => {
    after = tabs.update(folder, (l) => openExplorerPreview(l, input, recent))
  })
  for (const id of gone) if (!after.tabs[id]) useHelpersStore().removeHelper(folder, id)
}

/** Pin `tabId` wherever it is (a double click on the tab, an edit). Unknown ids and pinned tabs are left alone. */
export function pinPreviewTab(folder: string, tabId: string): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]?.tabs[tabId]?.preview) return
  tabs.update(folder, (l) => pinTab(l, tabId))
}

/* ---- The listener ------------------------------------------------------------------------------------------- */

function setPayload(layout: TabLayout, pane: AnyHelperPane): TabLayout {
  const tab = layout.tabs[pane.id]
  const input = tabOfPane(pane)
  if (!tab || !input) return layout
  if (
    JSON.stringify(tab.payload ?? null) === JSON.stringify(input.payload ?? null) &&
    tab.target === input.target
  ) {
    return layout
  }
  const l = JSON.parse(JSON.stringify(layout)) as TabLayout
  const next = l.tabs[pane.id]!
  if (input.payload === undefined) delete next.payload
  else next.payload = input.payload
  if (input.target === undefined) delete next.target
  else next.target = input.target
  return l
}

/**
 * The group a tab opened beside goes right of (tabs shell S-8): a Review companion stands beside its Review, wherever
 * the Review is; else the active group.
 */
function besideOf(layout: TabLayout): string | undefined {
  const review = Object.values(layout.tabs).find((t) => t.kind === 'review')
  if (!review) return undefined
  return Object.values(layout.groups).find((g) => g.tabOrder.includes(review.id))?.id
}

/** Whether `paneId` is the tab a group of `folder` shows. */
function isShown(folder: string, paneId: string): boolean {
  const layout = useTabsStore().layouts[folder]
  if (!layout) return false
  return Object.values(layout.groups).some((g) => g.activeTabId === paneId)
}

const listener: PaneListener = {
  opened(folder, opened, how) {
    // The operator opened a tab: a Folder View an agent's tab left on screen gives way to the tabs.
    if (how.focus) useTabsStore().releaseFolderView(folder)
    whenReady(folder, () => {
      const tabs = useTabsStore()
      // The pane as it is now: a change that landed while the layout loaded (a page's zoom, its address) is kept.
      const pane =
        useHelpersStore()
          .byWorktree.get(folder)
          ?.panes.find((p) => p.id === opened.id) ?? null
      if (!pane) return
      const input = tabOfPane(pane)
      if (!input) return
      // The agent showed something that has a tab (this pane's, or its target's): the caller owns it now.
      const held =
        tabs.layoutOf(folder).tabs[pane.id] ?? findTabByTarget(tabs.layoutOf(folder), input)
      if (held && how.mark) tabs.update(folder, (l) => setTabOwner(l, held.id, input))
      const layout = tabs.layoutOf(folder)
      if (layout.tabs[pane.id]) {
        // A target that already has a tab: the operator's open shows it, an agent's only marks it. An operator's
        // normal open of a file in preview (a double click in the Explorer, File…, a link) keeps it (T3).
        if (how.focus) {
          tabs.update(folder, (l) =>
            how.preview ? focusTab(l, pane.id) : pinTab(focusTab(l, pane.id), pane.id)
          )
        } else if (how.mark) markOpening(folder, pane.id)
        return
      }
      if (!how.focus) {
        placeForAgent(folder, input)
        if (how.mark && tabs.layoutOf(folder).tabs[pane.id]) markOpening(folder, pane.id)
        return
      }
      if (how.preview && !how.beside) {
        openPreview(folder, input)
        return
      }
      tabs.update(folder, (l) =>
        how.beside
          ? openBeside(l, input, pane.type === 'review-companion' ? besideOf(l) : undefined)
          : openTab(l, input)
      )
    })
  },
  removed(folder, paneId) {
    markUnseen(paneId, false)
    const tabs = useTabsStore()
    if (!tabs.layouts[folder]?.tabs[paneId]) return
    tabs.update(folder, (l) => closeTab(l, paneId))
  },
  changed(folder, pane) {
    const tabs = useTabsStore()
    if (!tabs.layouts[folder]?.tabs[pane.id]) return
    tabs.update(folder, (l) => setPayload(l, pane))
  },
  openSession(folder, sessionId, how) {
    if (how.focus) useTabsStore().releaseFolderView(folder)
    whenReady(folder, () => {
      const tabs = useTabsStore()
      const input = { kind: 'session' as const, target: sessionId, openedBy: 'operator' as const }
      if (!how.focus) {
        placeForAgent(folder, { ...input, openedBy: 'agent' })
        const tab = Object.values(tabs.layoutOf(folder).tabs).find(
          (t) => t.kind === 'session' && t.target === sessionId
        )
        if (tab) markOpening(folder, tab.id)
        return
      }
      tabs.update(folder, (l) => (how.beside ? openBeside(l, input) : openTab(l, input)))
      useSessionsStore().selectShown(sessionId, { followFocus: true })
    })
  },
  ensure: async (folder) => {
    await ensurePanes(folder)
  },
  onScreen: (folder, paneId) => isShown(folder, paneId)
}

/**
 * Place the tab of a session an agent started (`create_session` taking an empty selection, tabs shell S-7) where an
 * agent's tab goes: never the focus, never over what a group or the Folder View shows; marked.
 */
export function placeAgentSessionTab(folder: string, sessionId: string): void {
  listener.openSession(folder, sessionId, { focus: false, beside: false })
}

/* ---- Closing a pane tab ------------------------------------------------------------------------------------- */

let unsavedToastId: string | null = null

/**
 * Close the pane tab `tabId` as its pane closed (spec "Close another tab"): the pane's own close when it is mounted
 * (each keeps its discard guard), else the same rule here: a file with unsaved changes asks before it goes.
 */
export function closePaneTab(folder: string, tabId: string): void {
  const helpers = useHelpersStore()
  const tabs = useTabsStore()
  const pane = helpers.byWorktree.get(folder)?.panes.find((p) => p.id === tabId)
  if (!pane) {
    // A tab whose pane could not be rebuilt (its target is gone): only the tab is left to close.
    if (tabs.layouts[folder]?.tabs[tabId]) tabs.update(folder, (l) => closeTab(l, tabId))
    return
  }
  if (hasFocusRegionClose(tabId)) {
    closeRegion(tabId)
    return
  }
  if (!isDraftDirty(tabId)) {
    // A browser's own close (its old header X) forgot what the renderer held for the page first.
    if (pane.type === 'browser') useBrowserStore().forget(tabId)
    helpers.removeHelper(folder, tabId)
    return
  }
  const ui = useUiStore()
  const t = i18n.global.t
  if (unsavedToastId) ui.dismissToast(unsavedToastId)
  unsavedToastId = ui.pushToast({
    kind: 'warning',
    title: t('tabs.unsavedClose'),
    timeoutMs: 0,
    action: {
      label: t('tabs.unsavedDiscard'),
      handler: () => {
        unsavedToastId = null
        helpers.removeHelper(folder, tabId)
      }
    }
  })
}

/* ---- Install ------------------------------------------------------------------------------------------------ */

let installedFor: object | null = null
let stopLayoutWatch: WatchStopHandle | null = null

/** Wire the helpers store to the tab layouts, once per helpers store (a fresh Pinia replaces the wiring). */
export function installPaneTabSync(): void {
  const helpers = useHelpersStore()
  if (installedFor === helpers) return
  installedFor = helpers
  ready.clear()
  helpers.setPaneListener(listener)
  watchWindow()
  // It marks a record as seen when its tab comes on screen, also with no seal or index mounted.
  useArtifactsStore()
  // A tab that becomes its group's shown one never shines, also when no strip is mounted to see it happen. A session
  // tab that is closed takes its mark with it: the next tab of the folder can be minted with the same id.
  const tabs = useTabsStore()
  stopLayoutWatch?.()
  stopLayoutWatch = watch(
    () =>
      Object.entries(tabs.layouts)
        .flatMap(([folder, l]) =>
          Object.values(l.groups).map((g) => `${folder}|${g.activeTabId}|${g.tabOrder.join()}`)
        )
        .join(';'),
    () => {
      for (const [folder, l] of Object.entries(tabs.layouts)) {
        for (const g of Object.values(l.groups)) {
          if (g.activeTabId) setShineWaiting(markKey(folder, g.activeTabId), false)
        }
      }
      for (const key of unseenAgentTabs.value) {
        const own = sessionMark(key)
        const layout = own && tabs.layouts[own.folder]
        if (own && layout && !layout.tabs[own.tabId]) markUnseen(key, false)
      }
    }
  )
  // What an agent writes to a tab marks it (spec "Opened by an agent"): a terminal it typed in, a page it drove.
  window.api?.onTerminalActivity?.((e) => {
    if (e.kind === 'write') markAgentWrite(e.terminalId)
  })
  window.api?.onBrowserActivity?.((e) => {
    if (e.word === 'driving' || e.tabWord === 'driving') markAgentWrite(e.paneId)
  })
  // An edit keeps a preview tab (T3): its first unsaved change pins it.
  onDraftDirty((d) => pinPreviewTab(d.worktreePath, d.paneId))
  useSessionsStore().registerMigrateHandler((fromId, toId) => {
    const tabs = useTabsStore()
    for (const folder of Object.keys(tabs.layouts)) {
      const layout = tabs.layouts[folder]!
      if (Object.values(layout.tabs).some((t) => t.kind === 'session' && t.target === fromId)) {
        tabs.update(folder, (l) => retargetSessionTab(l, fromId, toId))
      }
      // The tabs that session's agent opened are now the new id's.
      tabs.update(folder, (l) => rekeyTabOwners(l, fromId, toId))
    }
  })
}
