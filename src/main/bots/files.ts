/**
 * Automations P8 S-2: a bot's files (spec "Files and what a run reads").
 *
 * A bot with a shell can put a link where Harnu expects a note, so no link that is there is followed:
 * `checkHome` (`gate-core.ts`) judges what `lstat` says, and a file is then opened through the folder
 * that was opened (`inHomeFolder`, which says what is left on macOS) and judged again once open.
 * Electron-free.
 */

import { constants, promises as fs, type Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { atomicWriteFile } from '../mcp/atomic-write'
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

/** `job` in a folder of the home that may not be there: then `none`. */
const inFolderIfThere = <T>(
  home: string,
  folder: string,
  none: T,
  job: (at: string) => Promise<T>
): Promise<T> =>
  inHomeFolder(home, folder, job).catch((e) => {
    if (errorCode(e) === 'ENOENT') return none
    throw e
  })

/** What is in a home that may be used, with every linked file left out. */
export type HomeContents =
  // `badHome` for a link, `homeFailed` for what cannot be read.
  | { ok: false; error: 'badHome' | 'homeFailed'; path: string }
  | {
      ok: true
      /** Every note, the newest first. */
      notes: { name: string; at: number }[]
      /** The days that have a journal, `YYYY-MM-DD.md`. */
      journal: string[]
      proposals: string[]
    }

/** Never throws: a bot can make its own folders unreadable, and that is no other bot's problem. */
export async function readHome(home: string): Promise<HomeContents> {
  const parts = [home, ...['bot.md', ...FOLDERS].map((n) => path.join(home, n))]
  const entries = await Promise.all(parts.map(async (p) => entryOf(p, await lstatOf(p))))
  // Judged before anything inside is listed: `readdir` would follow a linked folder.
  const first = checkHome({ home, entries })
  if (!first.ok) return { ...first, error: 'badHome' }

  type Listed = { folder: string; name: string; stat: Stats | null }
  let inside: Listed[][]
  try {
    inside = await Promise.all(
      FOLDERS.map((folder) =>
        inFolderIfThere(home, path.join(home, folder), [] as Listed[], async (at) => {
          const names = await fs.readdir(at)
          return Promise.all(
            names.map(async (name) => {
              const stat = await fs.lstat(path.join(at, name)).catch((e) => {
                if (errorCode(e) === 'ENOENT') return null // Deleted since it was listed.
                throw e
              })
              return { folder, name, stat }
            })
          )
        })
      )
    )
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
    proposals: plain('proposals', /^[^.].*\.json$/s).map((f) => f.name)
  }
}

// Without `O_NONBLOCK`, opening a pipe a bot left there would wait for ever.
const READ_PLAIN = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

async function readPlain(file: string, bytes: number, end: 'first' | 'last'): Promise<string> {
  const handle = await fs.open(file, READ_PLAIN).catch(() => null)
  if (!handle) return ''
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink > 1) return ''
    const size = Math.min(stat.size, bytes)
    const buffer = Buffer.alloc(size)
    const from = end === 'first' ? 0 : stat.size - size
    const { bytesRead } = await handle.read(buffer, 0, size, from)
    return buffer.toString('utf8', 0, bytesRead)
  } catch {
    return ''
  } finally {
    await handle.close()
  }
}

/**
 * The first (or last) `bytes` of `file`, inside `home`: '' when it is not there, or is not a plain
 * file with one name. Throws `BAD_HOME` when a folder on the way is a link.
 */
export const readInHome = (
  home: string,
  file: string,
  bytes: number,
  end: 'first' | 'last' = 'first'
): Promise<string> =>
  inFolderIfThere(home, path.dirname(file), '', (at) =>
    readPlain(path.join(at, path.basename(file)), bytes, end)
  )

/** All of `file`, inside `home`, for the file viewer; or why not. */
export async function readHomeFile(
  { home, file }: BotFile,
  limit: number
): Promise<Buffer | 'symlink' | 'not-found' | 'too-large' | 'read-failed'> {
  try {
    return await inHomeFolder(home, path.dirname(file), async (at) => {
      const handle = await fs.open(path.join(at, path.basename(file)), READ_PLAIN)
      try {
        const stat = await handle.stat()
        if (!stat.isFile()) return 'not-found'
        if (stat.nlink > 1) return 'symlink'
        if (stat.size > limit) return 'too-large'
        const buffer = Buffer.alloc(stat.size)
        const { bytesRead } = await handle.read(buffer, 0, stat.size, 0)
        return buffer.subarray(0, bytesRead)
      } finally {
        await handle.close()
      }
    })
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return 'not-found'
    return LINK_CODES.includes(errorCode(e)) ? 'symlink' : 'read-failed'
  }
}

/** Longer than a limit by more than a character, so what was cut can be told from what was not. */
const OVER = 8
const FIRST_LINE_BYTES = 1024

/** What a session of `bot` is told, read from its files now. Throws when its home may not be used. */
export async function readBotContext(
  bot: Bot,
  routines: RoutineLine[],
  today: string
): Promise<string> {
  const home = botHome(bot)
  const found = await readHome(home)
  if (!found.ok) {
    throw new Error(`${found.error === 'badHome' ? 'BAD_HOME' : 'HOME_FAILED'}: ${found.path}`)
  }
  // One more than the index holds, so the prompt says that notes were left out.
  const newest = found.notes.slice(0, MEMORY_LINES + 1)
  return buildBotContext({
    bot,
    who: await readInHome(home, path.join(home, 'bot.md'), WHO_LIMIT + OVER),
    memory: await Promise.all(
      newest.map(async ({ name, at }) => {
        const text = await readInHome(home, path.join(home, 'memory', name), FIRST_LINE_BYTES)
        return { name, at, firstLine: text.split('\n')[0] }
      })
    ),
    journal: await readInHome(
      home,
      path.join(home, 'journal', `${today}.md`),
      JOURNAL_LIMIT + OVER,
      'last'
    ),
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

/** A file in a bot's home: `file` is its path under `home`, however it was asked for. */
export interface BotFile {
  home: string
  file: string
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

export type HomeError = 'badHome' | 'homeTaken' | 'homeFailed'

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

/** Save an existing home: put back a folder that is missing, and write `bot.md` when `who` is given. */
export async function saveHome(
  home: string,
  who: string | undefined
): Promise<{ ok: true } | { ok: false; error: HomeError }> {
  const found = await readHome(home)
  if (!found.ok) return { ok: false, error: found.error }
  try {
    // A home that was deleted is made again.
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
