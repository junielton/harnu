/**
 * The browser pane's main-process service (T564 U1): the singletons (registry, access, view host) and the
 * seams the MCP handlers and the IPC layer share. Electron-bound glue; every decision it makes lives in the
 * pure modules next to it.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { readAgentBrowserWrites } from '../mcp/prefs'
import { scrubTerminalText } from '../scrub-terminal'
import { createBrowserAccess } from './access'
import { browserLeases } from './lease-singleton'
import { browserWriteQueue } from './write-queue'
import { app } from 'electron'
import type { BrowserActDeps } from './act-verbs'
import type { BrowserDeviceDeps } from './device-verbs'
import { createBrowserPrefsStore, type BrowserPrefsStore } from './browser-prefs'
import {
  browserReadOptIns,
  browserTrustedHostsFor,
  readUserProjects,
  type UserProjectsFile
} from '../user-projects'
import { resolveGateInput, type GateResolution } from './gate-resolve'
import { createBrowserRegistry } from './registry'
import { openPaneUrls } from './pane-urls'
import type { BrowserReadDeps } from './read-verbs'
import { BrowserViewHost, collectHarnuPorts } from './view-host'
import { resolveDiscardMs } from './lifecycle'
import { getContainersService } from '../containers/containers-ipc'
import { terminalRegistry } from '../terminal-registry'
import { normalizePath as normalizeFolderPath } from '../user-projects'
import { buildLocalServers, type LocalServerRow, type LocalServerStack } from './local-servers'
import { listenersFor, realProcIo, realRunCommand } from './local-servers-shell'
import { createRecentStore, topRecent, type RecentStore } from './recent-sites'
import { pickRestoreStacks, runRestore } from './restore-run'
import { findTab, moveTabToNewPane } from './tabs'
import type {
  BrowserTabCloseResult,
  BrowserTabMoveResult,
  BrowserTabNewOptions,
  BrowserTabResult
} from '../../shared/browser-tabs'
import { readHelpers } from '../helpers-store'
import { tabLayoutsStore } from '../tab-layouts-store'
import { isFolderDenied } from '../mcp/permission-core'
import { isArtifactTarget } from '../../shared/artifact-rule'
import { checkMarkdownReadAllowed, markdownKnownRoots } from '../markdown-read'
import { openOperatorPage, type OpenPageResult } from './open-page'
import { createPageService, type PageService } from './page-service'
import { createOverlayBridge, type OverlayBridge } from './overlay-bridge'
import type { BrowserVerbDeps } from './verbs-core'
import type { BrowserPartition } from './guest-prefs'
import type { PreviewPages, PageTab } from '../artifacts/preview'
import { parsePageUrl } from './page-url'
import { planScreenshot, SCREENSHOT_DEFAULT_JPEG_QUALITY } from './screenshot-plan'

export const browserRegistry = createBrowserRegistry(() => Date.now())

// Artifacts S-1: a pane's owner follows its terminal when the session changes id.
terminalRegistry.onOwnerRekey((from, to) => {
  for (const rec of browserRegistry.list()) {
    if (rec.ownerSessionId !== from) continue
    rec.ownerSessionId = to
    // The chip reads the pane's state: push it again.
    getBrowserHost().publishFlag(rec.paneId, rec.flagged)
  }
})
export const browserAccess = createBrowserAccess(() => Date.now())
browserRegistry.setDisconnectedProbe((paneId) => browserAccess.isDisconnected(paneId))
export { browserLeases }

/**
 * The operator's trusted dev hosts per folder (spec §7.2), kept in memory because classification is synchronous
 * and the file read is not. Keyed by the folder exactly as a pane carries it. Filled whenever a verb resolves its
 * gate (the file is read there anyway) and refreshed when the operator edits the list.
 */
const trustedHostsCache = new Map<string, readonly string[]>()

function trustedHostsSync(folder: string): readonly string[] {
  return trustedHostsCache.get(folder) ?? []
}

/** Read `folder`'s trusted hosts from the projects file into the cache. */
async function loadTrustedHosts(
  folder: string,
  file: UserProjectsFile
): Promise<readonly string[]> {
  const hosts = await browserTrustedHostsFor(file, folder)
  trustedHostsCache.set(folder, hosts)
  return hosts
}

/**
 * The operator edited a folder's trusted hosts or its read opt-in: re-read every folder that has a pane and tell
 * the open panes, so their origin badge, their chip and the next verb see it at once (spec §7.2: "re-evaluated at
 * every call"). Turning the opt-in off already ended the folder's leases in the setter.
 */
export async function refreshBrowserTrustedHosts(file?: UserProjectsFile): Promise<void> {
  const current = file ?? (await readUserProjects())
  const folders = new Set([
    ...trustedHostsCache.keys(),
    ...browserRegistry.list().map((r) => r.folder)
  ])
  for (const folder of folders) {
    await loadTrustedHosts(folder, current)
    await readOptInFor(folder, current)
  }
  if (host) for (const rec of browserRegistry.list()) host.refresh(rec.paneId)
}

/** The folder's browser-read opt-in as last read, for the display-only chip (the gate always reads the file). */
const readOptInCache = new Map<string, boolean>()

/** Whether the folder's browser-read opt-in is on (exact folder). */
async function readOptInFor(folder: string, file?: UserProjectsFile): Promise<boolean> {
  const on = (await browserReadOptIns(file ?? (await readUserProjects()), [folder])).has(folder)
  readOptInCache.set(folder, on)
  return on
}

/** `<userData>/browser-prefs.json`: the zoom remembered per origin (T572, spec §9.1). Read once, on first use. */
let prefsStore: BrowserPrefsStore | null = null
function browserPrefs(): BrowserPrefsStore {
  if (prefsStore) return prefsStore
  const file = join(app.getPath('userData'), 'browser-prefs.json')
  prefsStore = createBrowserPrefsStore({
    read: () => {
      try {
        return readFileSync(file, 'utf8')
      } catch {
        return null
      }
    },
    // Write beside and rename over: a crash mid-write never leaves half a file.
    write: (text) => {
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, text, { mode: 0o600 })
      renameSync(tmp, file)
    }
  })
  return prefsStore
}

/** The start page's Recent list, `<userData>/browser-recent.json`. Created on first use. */
let recentStore: RecentStore | null = null
function recentSites(): RecentStore {
  if (recentStore) return recentStore
  const file = join(app.getPath('userData'), 'browser-recent.json')
  recentStore = createRecentStore({
    now: () => Date.now(),
    io: {
      read: async () => {
        try {
          return await readFile(file, 'utf8')
        } catch {
          return null
        }
      },
      write: async (text) => {
        const tmp = `${file}.${process.pid}.tmp`
        await writeFile(tmp, text, 'utf8')
        await rename(tmp, file)
      }
    }
  })
  return recentStore
}

/** "Recent" for the start page of a pane in `folder`: its newest sites, at most 8 (browser-tabs S-5). */
export async function startRecentFor(
  folder: string
): Promise<Array<{ title: string; url: string; host: string }>> {
  return topRecent(await recentSites().list(folder)).map(({ title, url, host }) => ({
    title,
    url,
    host
  }))
}

/** The running containers of `folder` with published host ports, one entry each (browser-tabs S-5, D-5). */
async function dockerStacksOf(folder: string): Promise<LocalServerStack[]> {
  const snap = getContainersService()?.snapshot()
  if (!snap || !snap.dockerAvailable) return []
  const out: LocalServerStack[] = []
  for (const stack of snap.stacks) {
    const at = stack.attribution.folderPath ?? stack.attribution.path
    if (
      at === null ||
      (at !== folder && (await normalizeFolderPath(at).catch(() => at)) !== folder)
    ) {
      continue
    }
    for (const c of stack.containers) {
      if (c.running && c.ports.length > 0) {
        out.push({ folder, name: c.service ?? c.name, hostPorts: c.ports })
      }
    }
  }
  return out
}

/**
 * "Running in this folder" for the start page of a pane in `folder` (browser-tabs S-5, D-5). The folder is compared in
 * its canonical form, the one the terminal registry and the containers scan hold it in.
 */
export async function startServersFor(folder: string): Promise<LocalServerRow[]> {
  const canonical = await normalizeFolderPath(folder).catch(() => folder)
  return buildLocalServers({
    folder: canonical,
    platform: process.platform,
    stacks: await dockerStacksOf(canonical),
    terminals: terminalRegistry
      .listTerminalsByFolder(canonical)
      .map((t) => ({ folder: canonical, shellPid: t.shellPid })),
    listeners: (pids) =>
      listenersFor(process.platform, pids, {
        procIo: realProcIo,
        runCommand: realRunCommand,
        ownPid: process.pid
      })
  })
}

let mainWindowGetter: (() => BrowserWindow | null) | null = null
let host: BrowserViewHost | null = null
const pageLoadedListeners = new Set<(tab: PageTab) => void>()
let pages: PageService | null = null
let overlay: OverlayBridge | null = null
let mcpPort = 0
let bridge: { dispatch(command: string, payload: unknown): Promise<unknown> } | undefined

/** `index.ts` hands over the renderer command bridge, which page events ride to a session (T569 U2). */
export function bindBrowserBridge(b: {
  dispatch(command: string, payload: unknown): Promise<unknown>
}): void {
  bridge = b
}

/** The `harnu-page://` service. Created on first use, like the view host. */
export function getPageService(): PageService {
  if (pages) return pages
  pages = createPageService({
    registry: browserRegistry,
    access: browserAccess,
    getHost: () => getBrowserHost(),
    now: () => Date.now(),
    getBridge: () => bridge
  })
  return pages
}

/** The point-and-comment bridge (T573). Created on first use, like the view host. */
export function getOverlayBridge(): OverlayBridge {
  if (overlay) return overlay
  overlay = createOverlayBridge({
    registry: browserRegistry,
    access: browserAccess,
    getHost: () => getBrowserHost(),
    getWindow: () => mainWindowGetter?.() ?? null,
    now: () => Date.now(),
    getBridge: () => bridge
  })
  return overlay
}

/** `server.ts` reports the port it bound, so a page on that port classifies as `external` (spec §7.2). */
export function noteMcpPort(port: number): void {
  mcpPort = port
}

/**
 * Addresses of the open browser panes, read-only (autonomous cleanup U3.5: a stack whose port a pane is
 * looking at is in use). The view host is only touched when a pane exists.
 */
export function listOpenPaneUrls(): string[] {
  // Every TAB counts, the shown one or not: a background tab looking at a stack's port keeps that stack in use. The
  // pure list is keyed by tab id here, and each tab id resolves back to its pane for the live address.
  const paneOf = new Map<string, string>()
  const tabs = browserRegistry.list().flatMap((rec) =>
    rec.tabs.map((t) => {
      paneOf.set(t.tabId, rec.paneId)
      return { paneId: t.tabId, discarded: t.discarded }
    })
  )
  return openPaneUrls(tabs, (tabId) => {
    const paneId = paneOf.get(tabId)
    return paneId ? getBrowserHost().info(paneId, tabId)?.url : undefined
  })
}

/** The view host. Created on first use so a headless unit never builds electron views. */
export function getBrowserHost(): BrowserViewHost {
  if (host) return host
  const getWindow = mainWindowGetter ?? ((): BrowserWindow | null => null)
  host = new BrowserViewHost({
    getWindow,
    guestPreloadPath: join(__dirname, '../preload/browser-guest.js'),
    registry: browserRegistry,
    access: browserAccess,
    now: () => Date.now(),
    harnuPorts: () => collectHarnuPorts(mcpPort),
    trustedHosts: trustedHostsSync,
    readOptIn: (folder) => readOptInCache.get(folder) === true,
    leaseActive: (paneId, token) => browserLeases.isActive(paneId, token),
    onMainFrameCommit: (paneId, tabId) => {
      // The token of the tab that committed: a lease on another tab is not that tab's business.
      const token = host?.viewToken(paneId, tabId)
      if (token !== undefined) browserLeases.noteToken(paneId, token)
    },
    scrub: (text) => scrubTerminalText(text, os.homedir()),
    prefs: browserPrefs(),
    pageHooks: getPageService().hooks,
    onPageLoaded: (paneId, tabId) => {
      const tab = shownPages().find((t) => t.paneId === paneId && t.tabId === tabId)
      if (tab) for (const listener of pageLoadedListeners) listener(tab)
    },
    // A closed pane's pins go with it; a discarded one keeps them (spec §10.1).
    onPaneClosed: (paneId) => getOverlayBridge().forget(paneId),
    onViewDiscarded: (paneId) => getOverlayBridge().onViewDiscarded(paneId),
    discardMs: resolveDiscardMs(process.env, app.isPackaged),
    // The start page's Recent list: a committed navigation of an operator tab, then its title (S-5).
    recentSites: {
      visit: (folder, visit) =>
        void recentSites()
          .record(folder, visit)
          .catch(() => undefined),
      title: (folder, url, title) =>
        void recentSites()
          .setTitle(folder, url, title)
          .catch(() => undefined)
    }
  })
  // A lease that starts or ends repaints the pane's chip (display only).
  browserLeases.onChange((paneId) => host?.refresh(paneId))
  return host
}

/** The live tabs that show a page from a file: a live panel still at the file it was opened with. */
function shownPages(): PageTab[] {
  return (host?.pageTabs() ?? []).flatMap(({ paneId, tabId, url, loading }) => {
    const rec = browserRegistry.get(paneId)
    if (!rec?.pagePath || parsePageUrl(url)?.relPath !== rec.pagePath) return []
    const file = join(rec.pageRoot ?? rec.folder, rec.pagePath)
    return [{ paneId, tabId, folder: rec.folder, file, loading }]
  })
}

/** A preview's page picture is at most this wide: twice the preview's own width. */
const PAGE_PICTURE_MAX_DIM = 592

/** What the artifacts preview asks of the browser: which tabs show a page, and a picture of one. */
export const previewPages: PreviewPages = {
  showing: shownPages,
  onLoaded: (listener) => {
    pageLoadedListeners.add(listener)
    return () => void pageLoadedListeners.delete(listener)
  },
  async capture(paneId, tabId) {
    const mode = host?.viewMode(paneId, tabId)
    if (!host || !mode) return null
    const deviceMode = host.deviceMode(paneId)
    const plan = planScreenshot({ mode, fullPage: false, element: false, deviceMode })
    const quality = SCREENSHOT_DEFAULT_JPEG_QUALITY
    const request = { plan, format: 'png' as const, quality, maxDim: PAGE_PICTURE_MAX_DIM }
    const shot = await host.capture(paneId, request, tabId)
    return Buffer.from(shot.data)
  }
}

export function bindBrowserWindow(getWindow: () => BrowserWindow | null): void {
  mainWindowGetter = getWindow
}

/**
 * Create a pane the OPERATOR opened (the strip `+` menu's Browser). Operator panes use the operator partition and are
 * never capped (spec §10.1). A page's new window is a tab of its opener's pane, not a pane (browser-tabs D-2).
 */
export function openOperatorPane(opts: {
  folder: string
  url: string
  partition?: BrowserPartition
}): { paneId: string } {
  const paneId = `bp-${randomUUID().slice(0, 8)}`
  const now = Date.now()
  const partition = opts.partition ?? 'operator'
  browserRegistry.add({
    paneId,
    folder: opts.folder,
    name: 'browser',
    openedBy: 'operator',
    partition,
    ownerSessionId: null,
    createdAt: now,
    lastActiveAt: now,
    seenHosts: new Set<string>(),
    flagged: null,
    pagePath: null,
    allowNetwork: false
  })
  // The chip shows whether agents may read this pane: fetch the folder's opt-in once, then repaint.
  void readOptInFor(opts.folder).then(() => host?.refresh(paneId))
  try {
    getBrowserHost().create({ paneId, folder: opts.folder, partition, url: opts.url })
  } catch (err) {
    browserRegistry.remove(paneId)
    throw err
  }
  return { paneId }
}

/**
 * Reopen the browser panes `helpers.json` (or, once imported, `tab-layouts.json`) kept, DISCARDED (T574, spec §10.3): the registry knows them again, so
 * `browser_list` and the verbs see them, but no webContents exists until a pane is shown or driven. Run once at boot,
 * before the renderer hydrates its stacks. A pane that is already known is left alone.
 */
export async function restoreBrowserPanes(): Promise<number> {
  const home = os.homedir()
  return runRestore({
    // A folder whose side panes were imported into its tab layout restores its browsers from `tab-layouts.json`;
    // every other folder from `helpers.json`, as before (tabs shell S-1).
    readStacks: async () =>
      pickRestoreStacks(
        Object.entries((await readHelpers()).byWorktree).map(([worktreePath, state]) => ({
          worktreePath,
          panes: state.panes ?? []
        })),
        tabLayoutsStore().browserStacks()
      ),
    readProjects: async () => (await readUserProjects()).projects,
    isDirectory: (p) => {
      try {
        return statSync(p).isDirectory()
      } catch {
        return false
      }
    },
    hasGit: (p) => existsSync(join(p, '.git')),
    isBlocked: (folder, denied) => isFolderDenied(folder, [...denied], home),
    now: () => Date.now(),
    apply: ({ rec, pins, disconnected }) => {
      if (browserRegistry.get(rec.paneId)) return
      browserRegistry.add(rec)
      // Disconnect is "for good" (spec §7.4): it survives a restart, so reads and writes refuse again.
      if (disconnected) browserAccess.disconnect(rec.paneId)
      if (pins.length > 0) getOverlayBridge().restorePins(rec.paneId, pins)
      getBrowserHost().restoreDiscarded(rec.paneId)
    }
  })
}

/**
 * The operator's tab operations (browser-tabs S-2): the IPC handlers call these. A tab is added to, activated in or
 * closed in a pane; closing the last tab closes the pane for good, its access state and leases with it.
 */
export function openTabFromOperator(paneId: string, opts: BrowserTabNewOptions): BrowserTabResult {
  return getBrowserHost().newTab(paneId, opts)
}

export function duplicateTabFromOperator(paneId: string, tabId: string): BrowserTabResult {
  return getBrowserHost().duplicateTab(paneId, tabId)
}

export function activateTabFromOperator(paneId: string, tabId: string): boolean {
  return getBrowserHost().activateTab(paneId, tabId)
}

export function closeTabFromOperator(paneId: string, tabId: string): BrowserTabCloseResult {
  const res = getBrowserHost().closeTab(paneId, tabId)
  if (res.ok && res.paneClosed) {
    browserAccess.forget(paneId)
    browserLeases.forget(paneId)
  }
  return res
}

/**
 * The operator opens an `.html` artifact (Explorer, a path, a link): a live panel of theirs. The renderer
 * names the file; what may be shown, and from which root, is decided here.
 */
export async function openPageFromOperator(opts: {
  folder: string
  file: string
  /** The artifacts index: the record's session, which the page's events go to. */
  ownerSessionId?: string | null
}): Promise<OpenPageResult> {
  const file = path.resolve(opts.file)
  if (
    !isArtifactTarget({ type: 'file', path: file }) ||
    !checkMarkdownReadAllowed(file, await markdownKnownRoots()).ok
  ) {
    return { ok: false, error: 'PATH_NOT_ALLOWED' }
  }
  const deny = (await readUserProjects()).projects
    .filter((p) => p.agentDenied === true)
    .map((p) => p.path)
  const result = await openOperatorPage(
    { folder: opts.folder, file, ownerSessionId: opts.ownerSessionId ?? null },
    {
      now: () => Date.now(),
      newPaneId: () => `bp-${randomUUID().slice(0, 8)}`,
      registry: browserRegistry,
      host: getBrowserHost(),
      pages: getPageService().seam,
      folderBlocked: (folder) => isFolderDenied(folder, deny, os.homedir())
    }
  )
  if (result.ok && !result.reused) {
    void readOptInFor(opts.folder).then(() => host?.refresh(result.paneId))
  }
  return result
}

/** "Move to a new pane": the new pane is placed below the current one through the same event a popup pane uses. */
export function moveTabFromOperator(paneId: string, tabId: string): BrowserTabMoveResult {
  return moveTabToNewPane(
    {
      registry: browserRegistry,
      access: browserAccess,
      leases: browserLeases,
      host: getBrowserHost(),
      newPaneId: () => `bp-${randomUUID().slice(0, 8)}`,
      now: () => Date.now(),
      notifyPopup: (payload) => {
        // The chip shows whether agents may read the new pane: fetch the folder's opt-in once, then repaint.
        void readOptInFor(payload.worktreePath).then(() => host?.refresh(payload.paneId))
        mainWindowGetter?.()?.webContents.send('browser:popup', payload)
      }
    },
    paneId,
    tabId
  )
}

/** Close a pane from the operator's side (X button, a removed helper): the view, the record, the access state. */
export function closePaneFromOperator(paneId: string): void {
  getBrowserHost().destroy(paneId)
  browserRegistry.remove(paneId)
  browserAccess.forget(paneId)
  browserLeases.forget(paneId)
}

/**
 * The plan-level gate state of a pane-addressed browser verb (spec §6.3): resolved BEFORE planning so a refused
 * call never raises a confirm first. An unknown id leaves `pane` undefined, which the gate answers
 * `PANE_NOT_FOUND`. `folder` is the pane's own folder, the gate anchor for the folder block.
 */
export async function resolveBrowserGate(
  paneId: string | undefined,
  file?: UserProjectsFile,
  /** `browser_open` / `browser_list` carry a folder of their own: its trusted hosts are loaded for them. */
  folder?: string,
  /** The verb being judged: `browser_close` is the one write that outlives the kill-switch. */
  op?: string,
  /**
   * The tab the call names (browser-tabs S-6). Its view, origin and lease are what is judged: a lease is granted for
   * one view, so one on another tab does not cover this one. An id the pane does not hold is `TAB_NOT_FOUND`.
   */
  tabId?: string
): Promise<GateResolution> {
  const writesEnabled = await readAgentBrowserWrites()
  // Switching agent browser control off ends every lease. The Settings toggle does that itself; doing it here too
  // covers a pref flipped some other way. `close` keeps working with the switch off, so a call for it must not end
  // the lease the operator just granted for it (that would confirm again on every retry).
  if (!writesEnabled && op !== 'browser_close') browserLeases.revokeAll()
  const rec = paneId === undefined ? undefined : browserRegistry.get(paneId)
  const projects = file ?? (await readUserProjects())
  if (rec) await loadTrustedHosts(rec.folder, projects)
  else if (folder !== undefined) await loadTrustedHosts(folder, projects)
  const readOptIn = rec ? await readOptInFor(rec.folder, projects) : false
  // A lease on an operator pane rides on the folder's opt-in: whenever the opt-in is seen OFF the lease ends,
  // whatever turned it off, so turning it back on can never revive an old approval.
  if (rec && rec.openedBy === 'operator' && !readOptIn) browserLeases.revoke(rec.paneId)
  const token = rec ? getBrowserHost().viewToken(rec.paneId, tabId) : undefined
  const resolution = resolveGateInput({
    rec,
    liveUrl: rec ? (getBrowserHost().info(rec.paneId, tabId)?.url ?? '') : '',
    writesEnabled,
    disconnected: rec ? browserAccess.isDisconnected(rec.paneId) : false,
    paused: rec ? browserAccess.isPaused(rec.paneId) : false,
    readOptIn,
    leaseActive:
      rec !== undefined && token !== undefined ? browserLeases.isActive(rec.paneId, token) : false,
    writeDenied: rec ? browserLeases.isDenied(rec.paneId) : false,
    inputReady: rec ? getBrowserHost().inputReady(rec.paneId, tabId) : true,
    harnuPorts: collectHarnuPorts(mcpPort),
    trustedHosts: rec ? trustedHostsSync(rec.folder) : [],
    ...(op === 'browser_open' && folder !== undefined
      ? {
          agentPaneIds: browserRegistry.agentPanesIn(folder).map((p) => p.paneId),
          pagePathsInFolder: browserRegistry
            .list()
            .filter((p) => p.folder === folder && p.pagePath && !p.pageRoot)
            .map((p) => p.pagePath as string),
          openFolder: folder
        }
      : {})
  })
  if (rec && resolution.input.pane) {
    // The tab the call is judged on, for a refusal that must name it (PANE_INPUT_NOT_READY's reload).
    resolution.input.pane.tabId = tabId ?? rec.activeTabId
    if (tabId !== undefined && !findTab(rec, tabId)) resolution.input.pane.tabKnown = false
  }
  return resolution
}

/** What the handlers pass in: the bits of the MCP call context the verbs need. */
export interface BrowserHandlerEnv {
  bridge: { dispatch(command: string, payload: unknown): Promise<unknown> } | undefined
  sessionKnown(sessionId: string): boolean
  folderBlocked(folder: string): boolean
}

function dispatchOk(result: unknown): boolean {
  return !(
    typeof result === 'object' &&
    result !== null &&
    typeof (result as { error?: unknown }).error === 'string'
  )
}

/** The real dependencies of the verb logic, over the singletons above. */
export function makeBrowserVerbDeps(env: BrowserHandlerEnv): BrowserVerbDeps {
  const home = os.homedir()
  return {
    now: () => Date.now(),
    newPaneId: () => `bp-${randomUUID().slice(0, 8)}`,
    registry: browserRegistry,
    access: browserAccess,
    host: getBrowserHost(),
    writesEnabled: () => readAgentBrowserWrites(),
    leases: browserLeases,
    readOptIn: (folder) => readOptInFor(folder),
    trustedHosts: trustedHostsSync,
    harnuPorts: () => collectHarnuPorts(mcpPort),
    sessionKnown: (id) => env.sessionKnown(id),
    showPane: async (payload) => {
      if (!env.bridge) return false
      return dispatchOk(await env.bridge.dispatch('pane.browser', payload))
    },
    hidePane: async (folder, paneId) => {
      if (!env.bridge) return false
      return dispatchOk(
        await env.bridge.dispatch('pane.closePane', { worktreePath: folder, paneId })
      )
    },
    scrub: (text) => scrubTerminalText(text, home),
    alias: (folder) => path.basename(folder) || folder,
    folderBlocked: (folder) => env.folderBlocked(folder),
    pages: getPageService().seam
  }
}

/** Where a pane's saved screenshots go, relative to its folder (spec §6.2). */
export const SHOTS_DIR = '.harnu/out/browser/shots'

/** The dependencies of the reading verbs: the U1 set plus the clock, the screenshot writer and the panel data seam. */
export function makeBrowserReadDeps(env: BrowserHandlerEnv): BrowserReadDeps {
  return {
    ...makeBrowserVerbDeps(env),
    host: getBrowserHost(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    saveShot: async (folder, data, ext) => {
      const dir = join(folder, SHOTS_DIR)
      await mkdir(dir, { recursive: true })
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 6)}.${ext === 'jpeg' ? 'jpg' : 'png'}`
      await writeFile(join(dir, name), data, { mode: 0o644 })
      return `${SHOTS_DIR}/${name}`
    },
    // `browser_snapshot({ include: ['data'] })`: the live panel's saved data, from the same sidecar `harnu.getData()`
    // reads. A pane that is not showing one of our page files has none (`undefined` → the verb says so).
    pageData: async (paneId) => {
      const url = getBrowserHost().info(paneId)?.url
      if (!url) return undefined
      const seam = getPageService().seam
      const where = await seam.locate(url)
      // Only the pane's OWN folder: a page pane showing another folder's file never reads that folder's data.
      if (!where || where.folder !== browserRegistry.get(paneId)?.folder) return undefined
      return (await seam.state.read(where.folder, where.relPath)).data
    }
  }
}

/** The dependencies of the acting verbs: the reading set plus the per-pane write queue. */
export function makeBrowserActDeps(env: BrowserHandlerEnv): BrowserActDeps {
  return { ...makeBrowserReadDeps(env), host: getBrowserHost(), queue: browserWriteQueue }
}

/** The dependencies of the emulation, upload and download verbs: the acting set plus the real filesystem. */
export function makeBrowserDeviceDeps(env: BrowserHandlerEnv): BrowserDeviceDeps {
  return {
    ...makeBrowserActDeps(env),
    host: getBrowserHost(),
    uploadIo: {
      realpath: (p) => realpath(p),
      stat: async (p) => {
        try {
          const st = await stat(p)
          return { kind: st.isFile() ? 'file' : 'other', size: st.size }
        } catch {
          return null
        }
      }
    }
  }
}

/** The kill-switch went off: every pane's network capture ends at once (spec §7.4). */
export function stopAllBrowserCaptures(): void {
  if (host) host.stopAllCaptures('kill-switch')
  browserLeases.revokeAll()
}

/** The kill-switch flipped either way: no lease survives it, so one granted for `close` while off cannot be revived. */
export function revokeAllBrowserLeases(): void {
  browserLeases.revokeAll()
}

/** The origin-class inputs the gate uses for a folder's panes, so a disclosure classifies a URL exactly as it does. */
export function browserClassifyOptions(folder: string): {
  harnuPorts: number[]
  extraTrustedHosts: readonly string[]
} {
  return { harnuPorts: collectHarnuPorts(mcpPort), extraTrustedHosts: trustedHostsSync(folder) }
}
