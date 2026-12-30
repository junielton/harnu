/**
 * What {@link createCaptureIgnore} needs from the disk: the list of a checkout, and what the
 * repository holds. The only part of `.harnu/capture-ignore` that reads one.
 */

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { DATA_DIR } from '../data-dir'
import { createCaptureIgnore, IGNORE_FILE, type CaptureIgnore } from './capture-ignore'
import { trackedLink } from './memory-folder-link'

const FILE_MAX_BYTES = 64 * 1024

/** The top of the checkout a folder is in: the nearest folder up with a `.git`. */
function topOf(folder: string): string | null {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, '.git'))) return at
    if (path.dirname(at) === at) return null
  }
}

/** The repository's linked worktrees, as git records where each one stands. */
function worktreesOf(checkout: string): string[] {
  const admin = path.join(checkout, '.git', 'worktrees')
  let names: string[]
  try {
    names = readdirSync(admin)
  } catch {
    return []
  }
  return names.flatMap((name) => {
    try {
      const dotGit = readFileSync(path.join(admin, name, 'gitdir'), 'utf8').trim()
      return [path.dirname(path.resolve(admin, name, dotGit))]
    } catch {
      return []
    }
  })
}

const realOr = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** A file read whole and still: asked again when it changed while being read; else `false`. */
export function readSteady(
  stat: () => { size: number; mtimeMs: number },
  read: () => string
): string | false {
  let before = stat()
  for (let tries = 0; tries < 3; tries++) {
    const text = read()
    const after = stat()
    if (after.size === before.size && after.mtimeMs === before.mtimeMs) return text
    before = after
  }
  return false
}

/** The list of one checkout; null without one, `false` when what is there cannot be read. */
async function listOf(top: string): Promise<{ text: string; caseless: boolean } | null | false> {
  const file = path.join(top, DATA_DIR, IGNORE_FILE)
  try {
    lstatSync(file)
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : false
  }
  try {
    // The memory's own rule: a link git tracks is not followed, a person's own is.
    if (await trackedLink(realpathSync(top), [DATA_DIR, IGNORE_FILE])) return false
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > FILE_MAX_BYTES) return false
    let caseless = false
    try {
      // The same file under its name in capitals: this disk does not tell the two apart.
      caseless = statSync(path.join(top, DATA_DIR, IGNORE_FILE.toUpperCase())).ino === stat.ino
    } catch {
      caseless = false
    }
    const text = readSteady(
      () => statSync(file),
      () => readFileSync(file, 'utf8')
    )
    return text === false ? false : { text, caseless }
  } catch {
    return false
  }
}

const folderAt = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * The rules for what runs in `cwd` of a session of `folder`, whose repository's main checkout is
 * `checkout`: the list of the checkout `cwd` is in, else the main one's.
 */
export async function loadCaptureIgnore(
  folder: string,
  checkout: string,
  cwd: string = folder
): Promise<CaptureIgnore> {
  const own = topOf(cwd)
  const session = topOf(folder)
  const top = own ?? session
  const list = (top ? await listOf(top) : null) ?? (await listOf(checkout))
  const roots = [own, session, checkout].filter((r): r is string => r !== null)
  const others = worktreesOf(checkout)
  return createCaptureIgnore(list ? list.text : list, {
    roots: [...roots, ...roots.map(realOr)],
    others: [...others, ...others.map(realOr)],
    isDir: folderAt,
    home: homedir(),
    caseless: list ? list.caseless : false
  })
}
