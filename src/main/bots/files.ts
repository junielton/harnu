/**
 * Automations P8 S-2: a bot's files (spec "Files and what a run reads").
 *
 * A bot with a shell can put a link where Harnu expects a note, at any moment, so no file is read or
 * written through one: `checkHome` (`gate-core.ts`) judges what `lstat` says, `openInHome` refuses a
 * link anywhere on the way, and what it opened is judged before use. Folders are listed and made by
 * name (`inHomeFolder`), which is weaker on macOS. Electron-free.
 */

import { constants, promises as fs, type Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { atomicWriteFile } from '../mcp/atomic-write'
import { runFile } from '../spawn-runner'
import type { Bot } from '../automations/types'
import {
  botHome,
  buildBotContext,
  JOURNAL_LIMIT,
  MEMORY_LINES,
  WHO_LIMIT,
  type RoutineLine
} from './bots-core'
import { checkHome, type HomeFacts } from './gate-core'

const FOLDERS = ['memory', 'journal', 'proposals'] as const

/** Where a general bot with this slug lives. */
export const generalHome = (slug: string): string => path.join(homedir(), 'Harnu', 'bots', slug)

type Entry = HomeFacts['entries'][number]

const lstatOf = (p: string): Promise<Stats | null> => fs.lstat(p).catch(() => null)

function entryOf(p: string, s: Stats | null): Entry {
  if (!s) return { path: p, kind: 'missing', links: 0 }
  const kind = s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'folder' : 'file'
  return { path: p, kind, links: s.nlink }
}

const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code
const LINK_CODES: readonly (string | undefined)[] = ['ELOOP', 'ENOTDIR', 'BAD_HOME']

/** A folder of a home that is a link, or no folder, at the moment it is used. */
const badHome = (p: string): Error =>
  Object.assign(new Error(`BAD_HOME: ${p}`), { code: 'BAD_HOME' })
export const isBadHome = (e: unknown): boolean => errorCode(e) === 'BAD_HOME'

/**
 * A name for the folder `handle` has open. On Linux it stays that folder, whatever is renamed around
 * it. On macOS it mostly does: a folder swapped for a link at the very moment the name is used was
 * still followed, rarely, when measured. Where the system or the disk has no such name, it is `at`
 * itself, and a swap during the use is followed.
 */
async function steadyName(handle: FileHandle, at: string): Promise<string> {
  const open = await handle.stat({ bigint: true })
  const name =
    process.platform === 'darwin' ? `/.vol/${open.dev}/${open.ino}` : `/proc/self/fd/${handle.fd}`
  const named = await fs.stat(name, { bigint: true }).catch(() => null)
  return named?.dev === open.dev && named.ino === open.ino ? name : at
}

/**
 * Do `job` in `folder`, which is `home` or a folder below it. Each folder on the way is opened without
 * following a link, inside the one before it, so a folder that is a link is refused. `job` gets the
 * name to use for the folder; `steadyName` says how far it holds when the folder is swapped meanwhile.
 * Throws `BAD_HOME` for a link.
 */
export async function inHomeFolder<T>(
  home: string,
  folder: string,
  job: (at: string) => Promise<T>
): Promise<T> {
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = constants
  if (O_DIRECTORY === undefined || O_NOFOLLOW === undefined) {
    // Windows, where no bot runs: only the look before.
    if (await linkedInHome(home, folder)) throw badHome(folder)
    return job(folder)
  }
  const handles: FileHandle[] = []
  try {
    let at = ''
    for (const part of [home, ...path.relative(home, folder).split(path.sep).filter(Boolean)]) {
      const next = at === '' ? part : path.join(at, part)
      const handle = await fs.open(next, O_RDONLY | O_DIRECTORY | O_NOFOLLOW).catch((e) => {
        throw LINK_CODES.includes(errorCode(e)) ? badHome(folder) : e
      })
      handles.push(handle)
      at = await steadyName(handle, next)
    }
    return await job(at)
  } finally {
    await Promise.all(handles.map((h) => h.close()))
  }
}

// Without `O_NONBLOCK`, opening a pipe a bot left there would wait for ever.
const READ = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)
/** `<sys/fcntl.h>`: a link anywhere on the path is refused. Node has no name for it. */
const MACOS_NOFOLLOW_ANY = 0x20000000

/** A file in a bot's home: `file` is its path under `home`, however it was asked for. */
export interface BotFile {
  home: string
  file: string
}

/**
 * Open a file of a home so that no link is followed, at the file or at a folder below the home's
 * parent, whatever is swapped meanwhile. Throws `BAD_HOME` for a link. What was opened may still be no
 * plain file: the caller looks at the handle.
 */
async function openInHome({ home, file }: BotFile, flags: number): Promise<FileHandle> {
  try {
    if (process.platform === 'darwin') {
      const parent = path.dirname(home)
      const real = path.join(await fs.realpath(parent), path.relative(parent, file))
      return await fs.open(real, flags | MACOS_NOFOLLOW_ANY, 0o644)
    }
    return await inHomeFolder(home, path.dirname(file), (at) =>
      fs.open(path.join(at, path.basename(file)), flags | (constants.O_NOFOLLOW ?? 0), 0o644)
    )
  } catch (e) {
    throw LINK_CODES.includes(errorCode(e)) ? badHome(file) : e
  }
}

/** What is in a home that may be used, with every linked file left out. */
export type HomeContents =
  // A link; the home or `bot.md` missing; or one of them, or a notes folder, that cannot be read.
  | { ok: false; error: 'badHome' | 'homeGone' | 'homeFailed'; path: string }
  | {
      ok: true
      /** Every note, the newest first. */
      notes: { name: string; at: number }[]
      /** The days that have a journal, `YYYY-MM-DD.md`. */
      journal: string[]
      /** The files of suggestions, the newest first. */
      proposals: { name: string; at: number }[]
    }

const lstatIfThere = (p: string): Promise<Stats | null> =>
  fs.lstat(p).catch((e) => {
    if (errorCode(e) === 'ENOENT') return null
    throw e
  })

/** Never throws: a bot can make its own folders unreadable, and that is no other bot's problem. */
export async function readHome(home: string): Promise<HomeContents> {
  const rules = path.join(home, 'bot.md')
  type Listed = { folder: string; name: string; stat: Stats | null }
  let inside: Listed[][]
  try {
    const parts = [home, rules, ...FOLDERS.map((n) => path.join(home, n))]
    const entries = await Promise.all(parts.map(async (p) => entryOf(p, await lstatIfThere(p))))
    // Judged before anything inside is listed: `readdir` would follow a linked folder.
    const first = checkHome({ home, entries })
    if (!first.ok) return { ...first, error: 'badHome' }
    if (entries[0].kind === 'missing') return { ok: false, error: 'homeGone', path: home }

    inside = await Promise.all(
      FOLDERS.map((folder) =>
        inHomeFolder(home, path.join(home, folder), async (at) => {
          const names = await fs.readdir(at)
          return Promise.all(
            names.map(async (name) => ({
              folder,
              name,
              stat: await lstatIfThere(path.join(at, name))
            }))
          )
        }).catch((e): Listed[] => {
          if (errorCode(e) === 'ENOENT') return []
          throw e
        })
      )
    )
    if (entries[1].kind === 'missing') return { ok: false, error: 'homeGone', path: rules }
    const handle = await openInHome({ home, file: rules }, READ)
    try {
      // A pipe, say, holds no instructions.
      if (!isPlain(await handle.stat())) return { ok: false, error: 'homeFailed', path: rules }
    } finally {
      await handle.close()
    }
  } catch (e) {
    return { ok: false, error: isBadHome(e) ? 'badHome' : 'homeFailed', path: home }
  }
  const files = inside.flat()
  const checked = checkHome({
    home,
    entries: files.map((f) => entryOf(path.join(home, f.folder, f.name), f.stat))
  })
  if (!checked.ok) return { ...checked, error: 'badHome' }
  const skip = new Set(checked.skip)
  const plain = (folder: string, name: RegExp): { name: string; at: number }[] =>
    files
      .filter((f) => f.folder === folder && name.test(f.name) && f.stat?.isFile())
      .filter((f) => !skip.has(path.join(home, f.folder, f.name)))
      .map((f) => ({ name: f.name, at: f.stat!.mtimeMs }))
      .sort((a, b) => b.at - a.at)
  return {
    ok: true,
    notes: plain('memory', /^[^.].*\.md$/s),
    journal: plain('journal', /^\d{4}-\d{2}-\d{2}\.md$/).map((f) => f.name),
    proposals: plain('proposals', /^[^.].*\.json$/s)
  }
}

/**
 * Give Harnu back the right to look at the folders the bots of `project` share. A bot with a shell can take
 * it away, and then no other bot of the project would start. Only a real folder that cannot be opened is
 * touched, and it only gets back what its owner may do. What it cannot do shows when the home is read.
 */
async function openShared(project: string): Promise<void> {
  const { R_OK, X_OK } = constants
  const harnu = path.join(project, '.harnu')
  const closed = (at: string): Promise<boolean> =>
    fs.access(at, R_OK | X_OK).then(
      () => false,
      (e) => ['EACCES', 'EPERM'].includes(errorCode(e) ?? '')
    )
  for (const at of [project, harnu, path.join(harnu, 'bots')]) {
    if (!(await closed(at))) continue
    const stat = await lstatOf(at)
    if (stat && !stat.isDirectory()) return
    if (process.platform !== 'darwin') {
      if (stat) await fs.chmod(at, (stat.mode & 0o777) | 0o700).catch(() => {})
      continue
    }
    // `-h` does not follow a link that is put there meanwhile. `-N` takes a list of rights (ACL) away, which
    // can deny all this too; it would follow one, and there is no other way.
    for (const change of [['-h', 'u+rwx'], ['-N'], ['-h', 'u+rwx']]) {
      if (await closed(at)) await runFile('/bin/chmod', [...change, at]).catch(() => {})
    }
  }
}

/** `readHome` for a bot. One whose whole project is gone cannot be helped by a save: `homeFailed`. */
export async function readBotHome(bot: Bot): Promise<HomeContents> {
  if (bot.home === 'repo') await openShared(bot.folder)
  const found = await readHome(botHome(bot))
  if (found.ok || found.error !== 'homeGone' || bot.home === 'general') return found
  const project = await fs.stat(bot.folder).catch(() => null)
  return project?.isDirectory() ? found : { ok: false, error: 'homeFailed', path: bot.folder }
}

/** What is not a plain file with one name is no note. */
const isPlain = (s: Stats): boolean => s.isFile() && s.nlink === 1

/**
 * The first (or last) `bytes` of `file`, inside `home`: null when it is not there, cannot be read, or
 * is not a plain file with one name. Throws `BAD_HOME` for a link, at the file or on the way.
 */
export async function readInHome(
  home: string,
  file: string,
  bytes: number,
  end: 'first' | 'last' = 'first'
): Promise<string | null> {
  try {
    const handle = await openInHome({ home, file }, READ)
    try {
      const stat = await handle.stat()
      if (!isPlain(stat)) return null
      const size = Math.min(stat.size, bytes)
      const buffer = Buffer.alloc(size)
      const from = end === 'first' ? 0 : stat.size - size
      const { bytesRead } = await handle.read(buffer, 0, size, from)
      return buffer.toString('utf8', 0, bytesRead)
    } finally {
      await handle.close()
    }
  } catch (e) {
    if (isBadHome(e)) throw e
    return null
  }
}

/** All of `file`, inside `home`, for the file viewer; or why not. */
export async function readHomeFile(
  file: BotFile,
  limit: number
): Promise<Buffer | 'symlink' | 'not-found' | 'too-large' | 'read-failed'> {
  try {
    const handle = await openInHome(file, READ)
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) return 'not-found'
      if (!isPlain(stat)) return 'symlink'
      if (stat.size > limit) return 'too-large'
      const buffer = Buffer.alloc(stat.size)
      const { bytesRead } = await handle.read(buffer, 0, stat.size, 0)
      return buffer.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return 'not-found'
    return isBadHome(e) ? 'symlink' : 'read-failed'
  }
}

/** Create a file that is not there yet; `EEXIST` when it is. */
export async function createHomeFile(file: BotFile, data: Uint8Array): Promise<void> {
  const { O_WRONLY, O_CREAT, O_EXCL } = constants
  const handle = await openInHome(file, O_WRONLY | O_CREAT | O_EXCL)
  try {
    await handle.writeFile(data)
  } finally {
    await handle.close()
  }
}

let saving: Promise<unknown> = Promise.resolve()

/**
 * Save a note into the file itself, created when it is not there. Not through a temporary file and a
 * rename: a rename follows a folder swapped for a link. So a crash in the middle leaves it half
 * written, which the operator accepted. One save at a time, so two never mix. `onWrite` is told right
 * before the file changes.
 */
export function saveNote(file: BotFile, content: string, onWrite: () => void): Promise<void> {
  const job = async (): Promise<void> => {
    const { O_WRONLY, O_CREAT, O_NONBLOCK } = constants
    const handle = await openInHome(file, O_WRONLY | O_CREAT | (O_NONBLOCK ?? 0))
    try {
      if (!isPlain(await handle.stat())) throw badHome(file.file)
      const bytes = Buffer.from(content, 'utf8')
      onWrite()
      await handle.writeFile(bytes)
      await handle.truncate(bytes.length)
    } finally {
      await handle.close()
    }
  }
  const run = saving.then(job, job)
  saving = run.catch(() => {})
  return run
}

/** Longer than a limit by more than a character, so what was cut can be told from what was not. */
const OVER = 8
const FIRST_LINE_BYTES = 1024

const CONTEXT_ERROR = {
  badHome: 'BAD_HOME',
  homeGone: 'HOME_GONE',
  homeFailed: 'HOME_FAILED'
} as const

/** What a session of `bot` is told, read from its files now. Throws when its home may not be used. */
export async function readBotContext(
  bot: Bot,
  routines: RoutineLine[],
  today: string
): Promise<string> {
  const home = botHome(bot)
  const found = await readBotHome(bot)
  if (!found.ok) throw new Error(`${CONTEXT_ERROR[found.error]}: ${found.path}`)
  const who = await readInHome(home, path.join(home, 'bot.md'), WHO_LIMIT + OVER)
  // It was there a moment ago. A bot never runs on instructions that were not read.
  if (who === null) throw new Error(`${CONTEXT_ERROR.homeFailed}: ${home}`)
  // One more than the index holds, so the prompt says that notes were left out.
  const newest = found.notes.slice(0, MEMORY_LINES + 1)
  const memory = await Promise.all(
    newest.map(async ({ name, at }) => {
      const text = await readInHome(home, path.join(home, 'memory', name), FIRST_LINE_BYTES)
      return text === null ? [] : [{ name, at, firstLine: text.split('\n')[0] }]
    })
  )
  const day = `${today}.md`
  // A linked one is not in the list.
  const journal = found.journal.includes(day)
    ? await readInHome(home, path.join(home, 'journal', day), JOURNAL_LIMIT + OVER, 'last')
    : null
  return buildBotContext({
    bot,
    who,
    memory: memory.flat(),
    journal: journal ?? '',
    today,
    routines
  })
}

/** Whether `target`, inside `home`, is a link, has a second name, or is reached through a link. */
export async function linkedInHome(home: string, target: string): Promise<boolean> {
  const entries = [entryOf(home, await lstatOf(home))]
  let at = home
  for (const part of path.relative(home, target).split(path.sep).filter(Boolean)) {
    at = path.join(at, part)
    entries.push(entryOf(at, await lstatOf(at)))
  }
  const checked = checkHome({ home, entries })
  return !checked.ok || checked.skip.length > 0
}

/**
 * The home that holds `file`, or null. Also when the path spells the home in another way: another
 * letter case on a disk that ignores it, or through a link to the home.
 */
export async function findBotFile(file: string, homes: readonly string[]): Promise<BotFile | null> {
  const written = homes.find((home) => {
    const rel = path.relative(home, file)
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
  })
  if (written !== undefined) return { home: written, file }
  const idOf = (p: string): Promise<string | null> =>
    fs.stat(p, { bigint: true }).then(
      (s) => `${s.dev}:${s.ino}`,
      () => null
    )
  const ids = new Map<string | null, string>(
    await Promise.all(homes.map(async (home) => [await idOf(home), home] as const))
  )
  ids.delete(null)
  if (ids.size === 0) return null
  for (let at = file; ; at = path.dirname(at)) {
    const home = ids.get(await idOf(at))
    if (home !== undefined) return { home, file: path.join(home, path.relative(at, file)) }
    if (at === path.dirname(at)) return null
  }
}

export type HomeError = 'badHome' | 'homeGone' | 'homeTaken' | 'homeFailed'

/**
 * Create a home with its four parts. A folder that holds something is refused, and `bot.md` is created
 * only if it is not there. `undo` takes back what this call made, and nothing else.
 */
export async function createHome(
  home: string,
  who: string
): Promise<{ ok: true; undo: () => Promise<void> } | { ok: false; error: HomeError }> {
  const there = entryOf(home, await lstatOf(home))
  if (there.kind === 'link') return { ok: false, error: 'badHome' }
  if (there.kind === 'file') return { ok: false, error: 'homeTaken' }

  const made: (() => Promise<void>)[] = []
  const undo = async (): Promise<void> => {
    for (const back of made.reverse()) await back().catch(() => {})
  }
  try {
    if (there.kind === 'folder') {
      if ((await fs.readdir(home)).length > 0) return { ok: false, error: 'homeTaken' }
    } else {
      await fs.mkdir(path.dirname(home), { recursive: true })
      await fs.mkdir(home)
      made.push(() => fs.rmdir(home))
    }
    for (const folder of FOLDERS) {
      const dir = path.join(home, folder)
      await fs.mkdir(dir)
      made.push(() => fs.rmdir(dir))
    }
    const rules = path.join(home, 'bot.md')
    await fs.writeFile(rules, who, { flag: 'wx' })
    made.push(() => fs.unlink(rules))
    return { ok: true, undo }
  } catch (e) {
    await undo()
    const taken = (e as NodeJS.ErrnoException).code === 'EEXIST'
    return { ok: false, error: taken ? 'homeTaken' : 'homeFailed' }
  }
}

/**
 * Save an existing home: put back a folder that is missing, and write `bot.md` when `who` is given.
 * Only that makes a home or a `bot.md` that is missing again.
 */
export async function saveHome(
  home: string,
  who: string | undefined
): Promise<{ ok: true } | { ok: false; error: HomeError }> {
  const found = await readHome(home)
  if (!found.ok && !(found.error === 'homeGone' && who !== undefined)) {
    return { ok: false, error: found.error }
  }
  try {
    await fs.mkdir(home, { recursive: true })
    await inHomeFolder(home, home, async (at) => {
      for (const folder of FOLDERS) await fs.mkdir(path.join(at, folder), { recursive: true })
      if (who !== undefined) {
        const rules = path.join(at, 'bot.md')
        const mode = (await lstatOf(rules))?.mode ?? 0o644
        await atomicWriteFile(rules, who, mode & 0o777)
      }
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: isBadHome(e) ? 'badHome' : 'homeFailed' }
  }
}

/**
 * Write `next` over a `bot.md` that still says `was`, whole or not at all. Between that look and the
 * rename there is no lock, so an editor that saves in the same instant loses to it.
 */
export async function replaceRules(
  home: string,
  was: string,
  next: string
): Promise<'written' | 'changed' | 'badHome' | 'homeFailed'> {
  try {
    return await inHomeFolder(home, home, async (at) => {
      const rules = path.join(at, 'bot.md')
      const now = await readInHome(home, path.join(home, 'bot.md'), Buffer.byteLength(was) + 1)
      const stat = await lstatOf(rules)
      if (now !== was || !stat) return 'changed'
      await atomicWriteFile(rules, next, stat.mode & 0o777)
      return 'written'
    })
  } catch (e) {
    return isBadHome(e) ? 'badHome' : 'homeFailed'
  }
}

/** Delete `name` in `proposals/`: of a link, the link itself. One that cannot be deleted stays. */
export async function deleteProposalFile(home: string, name: string): Promise<void> {
  if (name !== path.basename(name)) return
  await inHomeFolder(home, path.join(home, 'proposals'), (at) =>
    fs.unlink(path.join(at, name))
  ).catch(() => {})
}

/** The real path of `p`; of its nearest folder that exists, plus the rest, when it is not there. */
export async function nearestReal(p: string): Promise<string> {
  const full = path.resolve(p)
  try {
    return await fs.realpath(full)
  } catch (e) {
    const up = path.dirname(full)
    if (errorCode(e) !== 'ENOENT' || up === full) throw e
    return path.join(await nearestReal(up), path.basename(full))
  }
}

/**
 * {@link nearestReal} for a place that is only closed to a bot: where it cannot be looked at, the name stands
 * for it. A bot can take away the right to look at a folder of its project.
 */
export async function nameOf(p: string): Promise<string> {
  const full = path.resolve(p)
  const up = path.dirname(full)
  return fs
    .realpath(full)
    .catch(async () => (up === full ? full : path.join(await nameOf(up), path.basename(full))))
}

/** Whether `p` is where its name says inside `root`: no part of it below `root` is a link, not even a dead one. */
export async function staysIn(root: string, p: string): Promise<boolean> {
  const rel = path.relative(root, p)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false
  let at = root
  for (const part of rel.split(path.sep).filter(Boolean)) {
    at = path.join(at, part)
    try {
      if ((await fs.lstat(at)).isSymbolicLink()) return false
    } catch (e) {
      return errorCode(e) === 'ENOENT'
    }
  }
  return true
}
