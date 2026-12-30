/**
 * The per-folder switch of the session digests, on by default.
 *
 * It lives in its own file, `<userData>/session-digests.json`, not on the folder's sidebar record:
 * that record goes when a worktree is removed, and Cleanup's digest of the removed worktree's
 * sessions must still find it off.
 */

import { app } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { probeGitMeta } from './git-probe'
import { atomicWriteFile } from './mcp/atomic-write'
import type { DigestRefusal, DigestSource } from './mcp/digest-core'
import { resolveMemoryCheckout } from './mcp/memory-core'
import { nearestFolderValue, normalizePath, withFileLock } from './user-projects'

export const SESSION_DIGESTS_FILE = 'session-digests.json'

interface StoredSwitch {
  enabled: boolean
  /** When it last went back on: sessions with no activity since are left undigested. */
  since?: string
}

interface SwitchFile {
  version: 1
  folders: Record<string, StoredSwitch>
}

/** What holds for one folder. */
export interface SessionDigestSetting {
  enabled: boolean
  since?: string
}

const filePath = (): string => join(app.getPath('userData'), SESSION_DIGESTS_FILE)

/**
 * The switch file cannot be read, so no folder's answer is known and no digest is written anywhere.
 * The message is what the failure notice shows.
 */
export class SessionDigestsUnreadable extends Error {
  constructor(
    readonly file: string,
    cause: unknown
  ) {
    super(
      `${file} cannot be read, so session summaries are stopped for every folder. Fix the ` +
        'file if you can; removing it turns summaries on everywhere, also for sessions that ' +
        'already ran.',
      { cause }
    )
  }
}

const isObject = (v: unknown): v is object =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Hand-edited or written by another version: anything not fully understood is not guessed at. */
function isSwitchFile(value: unknown): value is SwitchFile {
  const file = value as SwitchFile
  return (
    isObject(file) &&
    file.version === 1 &&
    isObject(file.folders) &&
    Object.values(file.folders).every((s) => isObject(s) && typeof s.enabled === 'boolean')
  )
}

/** Changes whenever the switch file does, so an answer read from it can be kept until then. */
export async function sessionDigestsStamp(): Promise<string> {
  try {
    const stat = await fs.stat(filePath())
    // `ctime` too: a change of mode (the file made unreadable) moves neither of the others.
    return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`
  } catch (err) {
    return (err as NodeJS.ErrnoException).code ?? 'unreadable'
  }
}

/** A missing file is "nothing switched"; a file that cannot be read throws, never "on". */
async function readFile(): Promise<SwitchFile> {
  try {
    const file: unknown = JSON.parse(await fs.readFile(filePath(), 'utf8'))
    if (!isSwitchFile(file)) throw new Error('unknown shape')
    return file
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, folders: {} }
    throw new SessionDigestsUnreadable(filePath(), err)
  }
}

async function lookUp(
  file: SwitchFile,
  folder: string,
  ownerRepo?: string
): Promise<SessionDigestSetting> {
  if (Object.keys(file.folders).length === 0) return { enabled: true }
  const at = (dir: string): StoredSwitch | undefined => file.folders[dir]

  const key = await normalizePath(folder)
  if (!existsSync(key)) {
    // The part of the path that is gone is the removed worktree and what was under it.
    for (let dir = key; !existsSync(dir) && dirname(dir) !== dir; dir = dirname(dir)) {
      const own = at(dir)
      if (own) return own
    }
    // Above a worktree kept beside its repository there is nothing of its own to read.
    if (ownerRepo && !key.startsWith((await normalizePath(ownerRepo)) + sep)) {
      return lookUp(file, ownerRepo)
    }
  }

  const near = await nearestFolderValue(folder, at)
  if (near) return near
  // A worktree kept beside its repository has no `.claude/worktrees` path to read the parent from.
  const main = resolveMemoryCheckout(folder, (await probeGitMeta(folder)).repoId)
  const inMain = at(await normalizePath(main))
  if (inMain) return inMain
  if (ownerRepo) return lookUp(file, ownerRepo)
  return { enabled: true }
}

/**
 * The switch of `folder`: its own value or the nearest one above it in the same checkout, else the
 * main checkout's, else on.
 */
export async function sessionDigestSetting(
  folder: string,
  ownerRepo?: string
): Promise<SessionDigestSetting> {
  return lookUp(await readFile(), folder, ownerRepo)
}

/** Set the folder's own value. Turning it back on records the moment. */
export async function setSessionDigests(
  folder: string,
  enabled: boolean,
  now: number = Date.now()
): Promise<void> {
  await withFileLock(filePath(), async () => {
    const file = await readFile()
    const key = await normalizePath(folder)
    const before = await lookUp(file, key)
    const since = !enabled ? undefined : before.enabled ? before.since : new Date(now).toISOString()
    file.folders[key] = { enabled, ...(since ? { since } : {}) }
    await fs.mkdir(app.getPath('userData'), { recursive: true })
    await atomicWriteFile(filePath(), `${JSON.stringify(file, null, 2)}\n`, 0o600)
  })
}

/** Whether a digest of this session may be written now; null when it may. */
export async function digestRefusal(source: DigestSource): Promise<DigestRefusal | null> {
  const setting = await sessionDigestSetting(source.folder, source.ownerRepo)
  if (!setting.enabled) return 'off'
  if (!setting.since || source.requested) return null
  const active = source.lastAt === null ? NaN : Date.parse(source.lastAt)
  return active >= Date.parse(setting.since) ? null : 'before-on'
}
