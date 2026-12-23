import { ipcMain } from 'electron'
import { resolve } from 'node:path'
import { isPathAllowed } from './settings'
import {
  getUserProjectHandoffInjection,
  readUserProjects,
  setUserProjectHandoffInjection
} from './user-projects'
import { scanFolders } from './claude-reader'
import { lastInjection, type InjectionRecord } from './handoff-injection'
import {
  SessionDigestsUnreadable,
  sessionDigestSetting,
  setSessionDigests
} from './session-digests'
import { readMemoryForFolder, resolveMemoryLocation, type MemoryPaneData } from './mcp/memory-store'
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

/** `rawFolder` as an absolute known folder, or the reason it is refused. */
export async function confine(
  rawFolder: string
): Promise<{ ok: true; folder: string } | { ok: false; code: MemoryDenyCode }> {
  if (typeof rawFolder !== 'string' || rawFolder.length === 0) {
    return { ok: false, code: 'invalid-path' }
  }
  const folder = resolve(rawFolder)
  if (!isPathAllowed(folder, await knownRoots())) return { ok: false, code: 'outside-roots' }
  return { ok: true, folder }
}

/**
 * Resolve + confine `rawFolder`, then read its repo memory. A relative input is
 * resolved with `path.resolve`; the FINAL absolute path is confined against the
 * known roots (a folder is contained by itself — `rel === ''` — so a sidebar
 * root passes).
 */
export async function readMemory(rawFolder: string): Promise<MemoryReadResult> {
  const at = await confine(rawFolder)
  if (!at.ok) return at
  return { ok: true, data: await readMemoryForFolder(at.folder) }
}

export type LastInjectionResult =
  { ok: true; last: InjectionRecord | null } | { ok: false; code: MemoryDenyCode }

export type HandoffInjectionResult =
  { ok: true; enabled: boolean } | { ok: false; code: MemoryDenyCode }

export type SessionDigestsResult =
  | { ok: true; enabled: boolean }
  | { ok: false; code: MemoryDenyCode }
  | { ok: false; code: 'switch-unreadable'; file: string }

/** The newest boot injection of this folder's memory (memory U2, F-6). */
export async function readLastInjection(rawFolder: string): Promise<LastInjectionResult> {
  const at = await confine(rawFolder)
  if (!at.ok) return at
  const { memoryDir } = await resolveMemoryLocation(at.folder)
  return { ok: true, last: await lastInjection(memoryDir) }
}

/** Whether a session starting in this folder is given the handoff. */
export async function readHandoffInjection(rawFolder: string): Promise<HandoffInjectionResult> {
  const at = await confine(rawFolder)
  if (!at.ok) return at
  return { ok: true, enabled: await getUserProjectHandoffInjection(at.folder) }
}

export async function writeHandoffInjection(
  rawFolder: string,
  enabled: boolean
): Promise<HandoffInjectionResult> {
  if (typeof enabled !== 'boolean') return { ok: false, code: 'invalid-path' }
  const at = await confine(rawFolder)
  if (!at.ok) return at
  await setUserProjectHandoffInjection(at.folder, enabled)
  return { ok: true, enabled }
}

/** A switch file that cannot be read is an answer the menu and the pane can say, not a throw. */
async function sayingUnreadable(
  answer: () => Promise<SessionDigestsResult>
): Promise<SessionDigestsResult> {
  try {
    return await answer()
  } catch (err) {
    if (!(err instanceof SessionDigestsUnreadable)) throw err
    return { ok: false, code: 'switch-unreadable', file: err.file }
  }
}

/** Whether the sessions of this folder leave a digest. */
export async function readSessionDigests(rawFolder: string): Promise<SessionDigestsResult> {
  const at = await confine(rawFolder)
  if (!at.ok) return at
  return sayingUnreadable(async () => ({
    ok: true,
    enabled: (await sessionDigestSetting(at.folder)).enabled
  }))
}

export async function writeSessionDigests(
  rawFolder: string,
  enabled: boolean
): Promise<SessionDigestsResult> {
  if (typeof enabled !== 'boolean') return { ok: false, code: 'invalid-path' }
  const at = await confine(rawFolder)
  if (!at.ok) return at
  return sayingUnreadable(async () => {
    await setSessionDigests(at.folder, enabled)
    return { ok: true, enabled }
  })
}

export type ConsolidationSetResult =
  { ok: true; enabled: boolean } | { ok: false; code: MemoryDenyCode }
export type ConsolidationViewResult =
  { ok: true; data: ConsolidationView } | { ok: false; code: MemoryDenyCode }

export function registerMemoryReadHandlers(): void {
  ipcMain.handle('memory:sessionDigests:get', (_e, args: { folder: string }) =>
    readSessionDigests(args?.folder ?? '')
  )
  ipcMain.handle('memory:sessionDigests:set', (_e, args: { folder: string; enabled: boolean }) =>
    writeSessionDigests(args?.folder ?? '', args?.enabled)
  )
  ipcMain.handle(
    'memory:consolidation:set',
    async (_e, args: { folder: string; on: boolean }): Promise<ConsolidationSetResult> => {
      const at = await confine(args?.folder)
      if (!at.ok) return at
      return { ok: true, enabled: await setMemoryConsolidation(at.folder, args.on === true) }
    }
  )
  ipcMain.handle(
    'memory:consolidation:view',
    async (_e, args: { folder: string }): Promise<ConsolidationViewResult> => {
      const at = await confine(args?.folder)
      if (!at.ok) return at
      return { ok: true, data: await memoryConsolidationView(at.folder) }
    }
  )
  ipcMain.handle('memory:read', (_e, args: { folder: string }): Promise<MemoryReadResult> => {
    const folder = args?.folder ?? ''
    return readMemory(folder)
  })
  ipcMain.handle('memory:lastInjection', (_e, args: { folder: string }) =>
    readLastInjection(args?.folder ?? '')
  )
  ipcMain.handle('memory:handoffInjection:get', (_e, args: { folder: string }) =>
    readHandoffInjection(args?.folder ?? '')
  )
  ipcMain.handle('memory:handoffInjection:set', (_e, args: { folder: string; enabled: boolean }) =>
    writeHandoffInjection(args?.folder ?? '', args?.enabled)
  )
}
