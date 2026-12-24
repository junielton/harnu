/**
 * Automations P8 S-2: a bot's files (spec "Files and what a run reads").
 *
 * A bot with a shell can put a link where Harnu expects a note, so nothing here follows one:
 * `checkHome` (`gate-core.ts`) judges what `lstat` says, and a file is opened with `O_NOFOLLOW` and
 * judged again once open. Electron-free.
 */

import { constants, promises as fs, type Stats } from 'node:fs'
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

/** What is in a home that may be used, with every linked file left out. */
export type HomeContents =
  | { ok: false; path: string }
  | {
      ok: true
      /** Every note, the newest first. */
      notes: { name: string; at: number }[]
      /** The days that have a journal, `YYYY-MM-DD.md`. */
      journal: string[]
      proposals: string[]
    }

export async function readHome(home: string): Promise<HomeContents> {
  const parts = [home, ...['bot.md', ...FOLDERS].map((n) => path.join(home, n))]
  const entries = await Promise.all(parts.map(async (p) => entryOf(p, await lstatOf(p))))
  // Judged before anything inside is listed: `readdir` would follow a linked folder.
  const first = checkHome({ home, entries })
  if (!first.ok) return first

  const inside = await Promise.all(
    FOLDERS.map(async (folder) => {
      const dir = path.join(home, folder)
      const names = await fs.readdir(dir).catch((): string[] => [])
      return Promise.all(
        names.map(async (name) => ({ folder, name, stat: await lstatOf(path.join(dir, name)) }))
      )
    })
  )
  const files = inside.flat()
  const checked = checkHome({
    home,
    entries: files.map((f) => entryOf(path.join(home, f.folder, f.name), f.stat))
  })
  if (!checked.ok) return checked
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

/** The first (or last) `bytes` of a plain file with one name, or '' when it is not one. */
export async function readPlain(
  file: string,
  bytes: number,
  end: 'first' | 'last' = 'first'
): Promise<string> {
  // Without `O_NONBLOCK`, opening a pipe a bot left there would wait for ever.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const handle = await fs.open(file, flags).catch(() => null)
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
  if (!found.ok) throw new Error(`BAD_HOME: ${found.path}`)
  // One more than the index holds, so the prompt says that notes were left out.
  const newest = found.notes.slice(0, MEMORY_LINES + 1)
  return buildBotContext({
    bot,
    who: await readPlain(path.join(home, 'bot.md'), WHO_LIMIT + OVER),
    memory: await Promise.all(
      newest.map(async ({ name, at }) => {
        const text = await readPlain(path.join(home, 'memory', name), FIRST_LINE_BYTES)
        return { name, at, firstLine: text.split('\n')[0] }
      })
    ),
    journal: await readPlain(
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
  if (!(await readHome(home)).ok) return { ok: false, error: 'badHome' }
  try {
    for (const folder of FOLDERS) await fs.mkdir(path.join(home, folder), { recursive: true })
    if (who !== undefined) {
      const rules = path.join(home, 'bot.md')
      const mode = (await lstatOf(rules))?.mode ?? 0o644
      await atomicWriteFile(rules, who, mode & 0o777)
    }
    return { ok: true }
  } catch {
    return { ok: false, error: 'homeFailed' }
  }
}
