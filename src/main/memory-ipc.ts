import { BrowserWindow, ipcMain } from 'electron'
import { basename, resolve } from 'node:path'
import { isPathAllowed } from './settings'
import {
  getUserProjectMemoryApproval,
  readUserProjects,
  setUserProjectMemoryApproval
} from './user-projects'
import { scanFolders } from './claude-reader'
import {
  readMemoryForFolder,
  readMemoryGraph,
  digestPagesOf,
  readMemoryPage,
  resolveMemoryLocation,
  type MemoryGraph,
  type MemoryPaneData
} from './mcp/memory-store'
import {
  acceptProposal,
  laneCounts,
  listLane,
  onProposalsChanged,
  rejectProposal,
  revertProposal,
  type Accept,
  type ActionResult,
  type Lane
} from './memory-runner/proposals'
import {
  memoryConsolidationView,
  setMemoryConsolidation,
  type ConsolidationView
} from './memory-runner/runtime'

/**
 * Confined project-memory reader for the renderer (T79 S3). The memory UI (the
 * folder-hover cue + the Memory pane, §4.2) hands us a folder path; we resolve it
 * to the repo's shared `.harnu/memory/` (`readMemoryForFolder` — §3.1) and return
 * the hot/decisions/timeline bundle ONLY when the folder is one of Harnu's *known
 * folders* (the pinned folders + the scanned `~/.claude` roots — the SAME policy
 * source the MCP gate uses in `server.ts` and the T74 markdown reader uses in
 * `markdown-read.ts`).
 *
 * This is the renderer's read-only twin of the `memory_read` MCP verb: the verb
 * is gated by the agent allowlist (an agent discloses project content), this is
 * gated by known-folder containment (a compromised renderer can't read an
 * arbitrary `.harnu/memory/` off disk). Reads never scaffold, so a repo with no
 * memory yet returns `{ ok:true, data:{ exists:false, … } }` — an honest empty
 * state, never an error.
 */

/** Machine-readable denial reasons — the renderer maps each to a localized steer. */
export type MemoryDenyCode = 'invalid-path' | 'outside-roots'

export type MemoryReadResult =
  { ok: true; data: MemoryPaneData } | { ok: false; code: MemoryDenyCode }

/**
 * The live known-folder roots: pinned user folders + scanned roots. Same policy
 * source as the MCP gate and the markdown reader, so a folder the operator can
 * see in the sidebar is exactly one the memory UI can read from.
 */
async function knownRoots(): Promise<string[]> {
  const [projectsFile, folders] = await Promise.all([readUserProjects(), scanFolders()])
  return [...projectsFile.projects.map((p) => p.path), ...folders.map((f) => f.path)]
}

/**
 * Resolve + confine `rawFolder`, then read its repo memory. A relative input is
 * resolved with `path.resolve`; the FINAL absolute path is confined against the
 * known roots (a folder is contained by itself — `rel === ''` — so a sidebar
 * root passes).
 */
export async function readMemory(rawFolder: string): Promise<MemoryReadResult> {
  if (typeof rawFolder !== 'string' || rawFolder.length === 0) {
    return { ok: false, code: 'invalid-path' }
  }
  const folder = resolve(rawFolder)
  if (!isPathAllowed(folder, await knownRoots())) return { ok: false, code: 'outside-roots' }
  const data = await readMemoryForFolder(folder)
  return { ok: true, data }
}

export type ConsolidationSetResult =
  { ok: true; enabled: boolean } | { ok: false; code: MemoryDenyCode }
export type ConsolidationViewResult =
  { ok: true; data: ConsolidationView } | { ok: false; code: MemoryDenyCode }

/** The folder resolved, or why the renderer may not act on it: the same gate the reader has. */
async function confine(raw: string): Promise<{ folder: string } | { code: MemoryDenyCode }> {
  if (typeof raw !== 'string' || raw.length === 0) return { code: 'invalid-path' }
  const folder = resolve(raw)
  return isPathAllowed(folder, await knownRoots()) ? { folder } : { code: 'outside-roots' }
}

export type ApprovalSetResult = { ok: true; on: boolean } | { ok: false; code: MemoryDenyCode }
export type ProposalsResult = { ok: true; data: Lane } | { ok: false; code: MemoryDenyCode }
export type ProposalActionResult = ActionResult | { ok: false; code: MemoryDenyCode }
export type MemoryGraphResult =
  { ok: true; data: MemoryGraph } | { ok: false; error: MemoryDenyCode | 'read-failed' }
export type MemoryPageResult = { ok: true; content: string } | { ok: false }

/** A repository with proposals waiting: one "Needs you" row. */
export interface WaitingRepo {
  folder: string
  alias: string
  count: number
  /** Epoch ms of the oldest one. */
  since: number
}

/** Every pinned repository with a parked proposal, its switch on or off. */
async function waitingRepos(): Promise<WaitingRepo[]> {
  const { projects } = await readUserProjects()
  const seen = new Map<string, WaitingRepo>()
  for (const project of projects) {
    try {
      const { memoryDir, checkout } = await resolveMemoryLocation(project.path)
      if (seen.has(memoryDir)) continue
      const { waiting, since } = await laneCounts(memoryDir)
      const alias = projects.find((p) => p.path === checkout)?.alias ?? basename(checkout)
      seen.set(memoryDir, { folder: checkout, alias, count: waiting, since })
    } catch (err) {
      console.warn('[memory] could not count proposals:', (err as Error).message)
    }
  }
  return [...seen.values()].filter((r) => r.count > 0)
}

/** A typed page or a digest of a repository's memory, and nothing else. */
async function readEvidencePage(memoryDir: string, page: string): Promise<MemoryPageResult> {
  if (typeof page !== 'string' || !/^(pages|sessions)\/[^/\\]+$/.test(page)) return { ok: false }
  // Only a file that is there: a link under a digest's name is not followed.
  if (page.startsWith('sessions/') && (await digestPagesOf(memoryDir, page)).length === 0) {
    return { ok: false }
  }
  const read = await readMemoryPage(memoryDir, page)
  return read.ok ? { ok: true, content: read.content } : { ok: false }
}

/** One lane call: the folder confined, then the repository's memory. */
function onMemory<A extends { folder: string }, T>(
  channel: string,
  work: (memoryDir: string, args: A) => Promise<T>
): void {
  ipcMain.handle(channel, async (_e, args: A) => {
    const at = await confine(args?.folder)
    if ('code' in at) return { ok: false, code: at.code }
    return work((await resolveMemoryLocation(at.folder)).memoryDir, args)
  })
}

export function registerMemoryReadHandlers(): void {
  ipcMain.handle(
    'memory:graph',
    async (_e, args: { folder: string; rebuild?: boolean }): Promise<MemoryGraphResult> => {
      const at = await confine(args?.folder)
      if ('code' in at) return { ok: false, error: at.code }
      try {
        const { memoryDir } = await resolveMemoryLocation(at.folder)
        const rebuild = args.rebuild === true
        return { ok: true, data: await readMemoryGraph(memoryDir, { now: Date.now(), rebuild }) }
      } catch {
        return { ok: false, error: 'read-failed' }
      }
    }
  )
  onProposalsChanged(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('memory:proposals:changed')
    }
  })
  onMemory('memory:proposals:list', async (memoryDir) => ({
    ok: true,
    data: await listLane(memoryDir)
  }))
  onMemory<Accept & { folder: string }, ActionResult>('memory:proposals:accept', (memoryDir, a) =>
    acceptProposal(memoryDir, a)
  )
  onMemory<{ folder: string; id: string }, ActionResult>('memory:proposals:reject', (dir, a) =>
    rejectProposal(dir, a.id)
  )
  onMemory<{ folder: string; id: string }, ActionResult>('memory:proposals:revert', (dir, a) =>
    revertProposal(dir, a.id)
  )
  onMemory<{ folder: string; page: string }, MemoryPageResult>('memory:page:read', (dir, a) =>
    readEvidencePage(dir, a.page)
  )
  ipcMain.handle('memory:proposals:waiting', async () => ({
    ok: true,
    data: await waitingRepos()
  }))
  ipcMain.handle(
    'memory:approval:set',
    async (_e, args: { folder: string; on: boolean }): Promise<ApprovalSetResult> => {
      const at = await confine(args?.folder)
      if ('code' in at) return { ok: false, code: at.code }
      await setUserProjectMemoryApproval(at.folder, args.on === true)
      return { ok: true, on: await getUserProjectMemoryApproval(at.folder) }
    }
  )
  ipcMain.handle(
    'memory:consolidation:set',
    async (_e, args: { folder: string; on: boolean }): Promise<ConsolidationSetResult> => {
      const at = await confine(args?.folder)
      if ('code' in at) return { ok: false, code: at.code }
      return { ok: true, enabled: await setMemoryConsolidation(at.folder, args.on === true) }
    }
  )
  ipcMain.handle(
    'memory:consolidation:view',
    async (_e, args: { folder: string }): Promise<ConsolidationViewResult> => {
      const at = await confine(args?.folder)
      if ('code' in at) return { ok: false, code: at.code }
      return { ok: true, data: await memoryConsolidationView(at.folder) }
    }
  )
  ipcMain.handle('memory:read', (_e, args: { folder: string }): Promise<MemoryReadResult> => {
    const folder = args?.folder ?? ''
    return readMemory(folder)
  })
}
