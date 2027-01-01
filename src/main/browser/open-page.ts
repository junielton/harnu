/**
 * Harnu's own opens of a page file (artifacts S-3, spec "Where a page and a snapshot are served from"):
 * `open_file` on an artifact, and the operator opening one. The file need not be in the folder its tab is in:
 * it is served from its **page root**, the checkout that holds it, or a snapshot's own `files/` directory.
 *
 * Only Harnu calls these. The paths `browser_open` accepts from an agent are not changed by them.
 */
import * as path from 'node:path'
import { checkoutOf, snapshotRootOf } from '../artifacts/store'
import { buildDiscardState } from './lifecycle'
import { isHtmlFile, jailVerbPath } from './page-url'
import { MAX_AGENT_PANES_PER_FOLDER, type BrowserPaneRecord } from './registry'
import { mintTabId } from './tabs'
import { announceOwner, type BrowserVerbDeps } from './verbs-core'

/** The directory a page file is served from. */
export async function pageRootFor(file: string): Promise<string> {
  const abs = path.resolve(file)
  return snapshotRootOf(abs) ?? (await checkoutOf(path.dirname(abs))) ?? path.dirname(abs)
}

export type OpenPageDeps = Pick<
  BrowserVerbDeps,
  'now' | 'newPaneId' | 'registry' | 'host' | 'pages' | 'folderBlocked'
>

interface PageTarget {
  url: string
  /** The page file, relative to the page root. */
  pagePath: string
  /** `null` when the root is the folder the tab is in. */
  pageRoot: string | null
}

type Refused = { ok: false; error: string }

/** Check `file` as the panel will serve it, or say why it cannot be shown as a page. */
async function pageTarget(
  folder: string,
  file: string,
  deps: OpenPageDeps
): Promise<PageTarget | Refused> {
  if (!path.isAbsolute(file) || !isHtmlFile(file)) return { ok: false, error: 'BAD_ARGS' }
  const root = await pageRootFor(file)
  if (deps.folderBlocked(folder) || deps.folderBlocked(root)) {
    return { ok: false, error: 'FOLDER_NOT_ALLOWED' }
  }
  const tabFolder = await deps.pages.folderFor(folder)
  const served = await deps.pages.folderFor(root)
  if (!tabFolder || !served) return { ok: false, error: 'PATH_NOT_ALLOWED' }
  const verdict = await jailVerbPath({ folder: served, rawPath: file, fs: deps.pages.fs })
  if (!verdict.ok) return { ok: false, error: 'PATH_NOT_ALLOWED' }
  return {
    url: deps.pages.urlFor(verdict.realFolder, verdict.relPath),
    pagePath: verdict.relPath,
    pageRoot: served.realFolder === tabFolder.realFolder ? null : root
  }
}

function pagePane(
  paneId: string,
  folder: string,
  target: PageTarget,
  by: Pick<BrowserPaneRecord, 'openedBy' | 'partition' | 'ownerSessionId'>,
  now: number
): BrowserPaneRecord {
  return {
    paneId,
    folder,
    name: path.posix.basename(target.pagePath),
    ...by,
    createdAt: now,
    lastActiveAt: now,
    seenHosts: new Set<string>(),
    flagged: null,
    pagePath: target.pagePath,
    ...(target.pageRoot ? { pageRoot: target.pageRoot } : {}),
    allowNetwork: false
  }
}

export type OpenPageResult = ({ ok: true; paneId: string; reused: boolean } & PageTarget) | Refused

/**
 * The operator opens a page file in a tab of `folder` (Explorer, a path, a link, the artifacts index). The pane
 * is theirs: no record and no part in the agent pane limit. The index names the session of the record as its owner,
 * so what the page sends goes where it went before (S-4).
 */
export async function openOperatorPage(
  args: { folder: string; file: string; ownerSessionId?: string | null },
  deps: OpenPageDeps
): Promise<OpenPageResult> {
  const target = await pageTarget(args.folder, args.file, deps)
  if ('ok' in target) return target
  const held = deps.registry.findPagePane(args.folder, target.pagePath, target.pageRoot)
  if (held) {
    if (args.ownerSessionId) held.ownerSessionId = args.ownerSessionId
    return { ok: true, paneId: held.paneId, reused: true, ...target }
  }

  const paneId = deps.newPaneId()
  const rec = pagePane(
    paneId,
    args.folder,
    target,
    { openedBy: 'operator', partition: 'operator', ownerSessionId: args.ownerSessionId ?? null },
    deps.now()
  )
  deps.registry.add(rec)
  try {
    deps.host.create({ paneId, folder: args.folder, partition: rec.partition, url: target.url })
  } catch (err) {
    deps.registry.remove(paneId)
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  return { ok: true, paneId, reused: false, ...target }
}

/**
 * `open_file` on an artifact page. It is the live panel `browser_open({ path })` gives, with one difference:
 * it never fails on the agent pane limit. At the limit the tab is made paused, and loads when it is seen.
 */
export async function openAgentPage(
  args: { folder: string; file: string; ownerSessionId: string | null; artifactId?: string },
  deps: BrowserVerbDeps
): Promise<OpenPageResult> {
  const target = await pageTarget(args.folder, args.file, deps)
  if ('ok' in target) return target
  const held = deps.registry.findPagePane(args.folder, target.pagePath, target.pageRoot)
  if (held) {
    deps.registry.touch(held.paneId)
    const owner = args.ownerSessionId ?? held.ownerSessionId
    await announceOwner(held, owner, deps, args.artifactId)
    return { ok: true, paneId: held.paneId, reused: true, ...target }
  }

  const full = deps.registry.agentPanesIn(args.folder).length >= MAX_AGENT_PANES_PER_FOLDER
  const paneId = deps.newPaneId()
  const now = deps.now()
  const rec = pagePane(
    paneId,
    args.folder,
    target,
    { openedBy: 'agent', partition: 'agent', ownerSessionId: args.ownerSessionId },
    now
  )
  if (full) pause(rec, target.url, now)
  deps.registry.add(rec)
  try {
    if (full) deps.host.restoreDiscarded?.(paneId)
    else
      deps.host.create({ paneId, folder: args.folder, partition: rec.partition, url: target.url })
    const shown = await deps.showPane({
      worktreePath: args.folder,
      paneId,
      name: rec.name,
      url: target.url,
      openedBy: 'agent',
      ownerSessionId: args.ownerSessionId,
      partition: rec.partition,
      pagePath: target.pagePath,
      ...(target.pageRoot ? { pageRoot: target.pageRoot } : {}),
      ...(args.artifactId ? { artifactId: args.artifactId } : {})
    })
    if (!shown) throw new Error('the renderer did not show the pane')
  } catch (err) {
    deps.host.destroy(paneId)
    deps.registry.remove(paneId)
    deps.access.forget(paneId)
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  return { ok: true, paneId, reused: false, ...target }
}

/** A tab with no page yet: the address it loads from when the operator looks at it. */
function pause(rec: BrowserPaneRecord, url: string, now: number): void {
  const discarded = buildDiscardState({
    reason: 'restored',
    url,
    title: rec.name,
    scroll: null,
    zoom: 1,
    now,
    hiddenSince: null
  })
  const tabId = mintTabId()
  rec.tabs = [{ tabId, hostView: 'page', discarded }]
  rec.activeTabId = tabId
  rec.discarded = discarded
}
