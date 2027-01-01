/**
 * The per-folder switch of what Harnu captures of a session (its digest, and the text it keeps), and
 * the default a folder with no value of its own follows, on unless the operator turns it off.
 *
 * It lives in its own file, `<userData>/session-digests.json`, not on the folder's sidebar record:
 * that record goes when a worktree is removed, and Cleanup's digest of the removed worktree's
 * sessions must still find it off.
 */

import { app } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { probeGitIdentity } from './git-probe'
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
  /**
   * 2 while capture is off by default. A Harnu that reads version 1 only takes that for a file it
   * cannot read and writes nothing, so it cannot capture what the default leaves out.
   */
  version: 1 | 2
  folders: Record<string, StoredSwitch>
  /** Said by every version 2 file, so that no other file of that version is taken for one. */
  captureByDefault?: false
  /** When the default last went back on; only beside version 1. */
  since?: string
}

/** What holds for one folder. */
export interface SessionDigestSetting {
  enabled: boolean
  since?: string
  /**
   * Git cannot say whose the folder is, so it is not known to be on or off: nothing new is taken
   * in of it (`enabled` is false), and nothing kept of it is erased.
   */
  unknown?: true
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
    (file.version === 1 || (file.version === 2 && file.captureByDefault === false)) &&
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

/** What holds where no folder says anything. */
const byDefault = ({ version, since }: SwitchFile): SessionDigestSetting =>
  version === 2 ? { enabled: false } : { enabled: true, ...(since ? { since } : {}) }

/** The real path, also of a folder that is gone below a part that is still there. */
async function realKey(folder: string): Promise<string> {
  let there = await normalizePath(folder)
  const gone: string[] = []
  while (!existsSync(there) && dirname(there) !== there) {
    gone.unshift(basename(there))
    there = dirname(there)
  }
  return gone.length ? join(await normalizePath(there), ...gone) : there
}

/**
 * The value of the nearest folder above `key` that no repository lies between: what a folder that is
 * no git repository takes. `.git` is looked for as a file system entry, so no git is asked.
 */
function fromAbove(
  key: string,
  at: (dir: string) => StoredSwitch | undefined
): StoredSwitch | undefined {
  // No folder above holds a value: nothing to walk the disk for.
  let above = false
  for (let dir = dirname(key), last = key; dir !== last && !above; last = dir, dir = dirname(dir)) {
    above = !!at(dir)
  }
  if (!above) return undefined
  for (let dir = key; !existsSync(join(dir, '.git')) && dirname(dir) !== dir;) {
    dir = dirname(dir)
    const own = at(dir)
    if (own) return own
  }
  return undefined
}

/** Who asks about a folder. */
export interface SwitchQuestion {
  /** The repository recorded for the session. */
  ownerRepo?: string
  /** A folder the session only ran a command in, not one it ran in or under. */
  elsewhere?: boolean
}

async function lookUp(
  file: SwitchFile,
  folder: string,
  { ownerRepo, elsewhere, recorded }: SwitchQuestion & { recorded?: true } = {}
): Promise<SessionDigestSetting> {
  if (Object.keys(file.folders).length === 0) return byDefault(file)
  const at = (dir: string): StoredSwitch | undefined => file.folders[dir]

  const key = await realKey(folder)
  const there = existsSync(key)
  const owner = ownerRepo ? await realKey(ownerRepo) : undefined
  /** The repository is asked about itself: its value goes by its path, which needs no git. */
  const askOwner = (): Promise<SessionDigestSetting> => lookUp(file, owner!, { recorded: true })
  if (!there) {
    // The part of the path that is gone is the removed worktree and what was under it.
    for (let dir = key; !existsSync(dir) && dirname(dir) !== dir; dir = dirname(dir)) {
      const own = at(dir)
      if (own) return own
    }
    // Above a worktree kept beside its repository there is nothing of its own to read.
    if (owner && !key.startsWith(owner + sep)) return askOwner()
  }

  const near = await nearestFolderValue(key, at)
  if (near) return near
  // A worktree kept beside its repository has no `.claude/worktrees` path to read the parent from.
  const git = await probeGitIdentity(key)
  const inMain = at(await normalizePath(resolveMemoryCheckout(key, git.meta.repoId)))
  if (inMain) return inMain
  // The session's own folder, which git no longer places: the recorded repository decides.
  const unplaced = !elsewhere && git.state !== 'known'
  if (unplaced && owner && owner !== key) return askOwner()
  // A removed folder may have been a repository of its own, so nothing above it turns it off.
  const above = fromAbove(key, at)
  if (above && (there || above.enabled)) return above
  // Off by default, a folder that is there is asked for itself: a command an on folder's session
  // ran in another repository is not turned on by that.
  if (owner && owner !== key && (file.version === 1 || !there)) return askOwner()
  if (file.version === 2 && git.state === 'unknown' && there && !recorded) {
    return { enabled: false, unknown: true }
  }
  return byDefault(file)
}

/**
 * The switch of `folder`: its own value or the nearest one above it in the same checkout, else the
 * main checkout's, else that of a folder above with no repository in between, else the default.
 * With the default off, a folder git cannot place and no recorded repository speaks for is `unknown`.
 */
export async function sessionDigestSetting(
  folder: string,
  ownerRepo?: string,
  { elsewhere }: Pick<SwitchQuestion, 'elsewhere'> = {}
): Promise<SessionDigestSetting> {
  return lookUp(await readFile(), folder, { ownerRepo, elsewhere })
}

/** Writes the file anew as `edit` leaves it, one writer at a time. */
async function change(edit: (file: SwitchFile) => Promise<void>): Promise<void> {
  await withFileLock(filePath(), async () => {
    const file = await readFile()
    await edit(file)
    await fs.mkdir(app.getPath('userData'), { recursive: true })
    await atomicWriteFile(filePath(), `${JSON.stringify(file, null, 2)}\n`, 0o600)
  })
}

/** Set the folder's own value. Turning it back on records the moment. */
export async function setSessionDigests(
  folder: string,
  enabled: boolean,
  now: number = Date.now()
): Promise<void> {
  await change(async (file) => {
    const key = await normalizePath(folder)
    const before = await lookUp(file, key)
    const since = !enabled ? undefined : before.enabled ? before.since : new Date(now).toISOString()
    file.folders[key] = { enabled, ...(since ? { since } : {}) }
  })
}

/** Whether a folder with no value of its own is captured. */
export async function captureByDefault(): Promise<boolean> {
  return (await readFile()).version === 1
}

/** Set the default. Turning it back on records the moment, as a folder's switch does. */
export async function setCaptureByDefault(
  enabled: boolean,
  now: number = Date.now()
): Promise<void> {
  await change(async (file) => {
    if (enabled === (file.version === 1)) return
    file.version = enabled ? 1 : 2
    if (enabled) {
      file.since = new Date(now).toISOString()
      delete file.captureByDefault
    } else {
      file.captureByDefault = false
      delete file.since
    }
  })
}

/** Whether a digest of this session may be written now; null when it may. */
export async function digestRefusal(source: DigestSource): Promise<DigestRefusal | null> {
  const setting = await sessionDigestSetting(source.folder, source.ownerRepo, source)
  if (setting.unknown) return 'unknown'
  if (!setting.enabled) return 'off'
  if (!setting.since || source.requested) return null
  const active = source.lastAt === null ? NaN : Date.parse(source.lastAt)
  return active >= Date.parse(setting.since) ? null : 'before-on'
}
