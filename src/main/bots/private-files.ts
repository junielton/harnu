/**
 * What no session of a bot may read (ADR-0030, contracts §3): the homes of other bots, Claude Code's
 * private files and Harnu's data folder, as they are on the disk now. `gate-core.ts` is pure and turns the
 * list into rules, so the looking is here, and it is done again at every start, resume and fork.
 *
 * A list that is short without a word would leave a file open, so whatever cannot be listed throws
 * {@link Unlisted}, and the session does not start. The one exception is the bots folder of another project,
 * which may be on a disk that is away, or closed by macOS or by a bot of that project: it is closed whole
 * instead, or one such project would stop every bot.
 */

import { promises as fs, type Dirent } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { fleetProjectsRoot, getFleetFolders, lastScanOk } from '../fleet-model'
import type { CredentialPath } from '../mcp/credential-files'
import { BOT_SKILLS, type PrivatePath } from './gate-core'
import { inOneOf, leadsTo, SANDBOX_TEMP } from './network'
import { NOT_A_LINK, openPlain } from '../plain-file'
import { generalHome, lookAt, nameOf, nearestReal } from './files'

const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code
/** A place that could not be listed, so the list would be short. */
export class Unlisted extends Error {
  constructor(readonly path: string) {
    super(`cannot be listed: ${path}`)
  }
}
/** A project's bots folder with more folders than bots can have been there: one of them may make any number. */
export class TooManyHomes extends Error {
  constructor(readonly path: string) {
    super(`too many folders: ${path}`)
  }
}
/** A folder that a link in `~/.ssh` leads to and the bot needs, with more than {@link WIDE_LIMIT} files in it. */
export class TooManyFiles extends Error {
  constructor(
    readonly path: string,
    readonly link: string
  ) {
    super(`too many files: ${path}, from ${link}`)
  }
}
/** Folders in one bots folder that no store or record names. Each is closed as a removed bot's home. */
export const HOMES_LIMIT = 200
const holds = (root: string, p: string): boolean => p === root || p.startsWith(root + path.sep)

/** What is in `at`; nothing when there is no such folder. */
async function entriesOf(at: string): Promise<Dirent[]> {
  try {
    return await fs.readdir(at, { withFileTypes: true })
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return []
    throw new Unlisted(at)
  }
}

// ---- Other bots ------------------------------------------------------------------------------

/** No folder there, for a bot as for Harnu. */
export const ABSENT: readonly (string | undefined)[] = ['ENOENT', 'ENOTDIR', 'ELOOP']

/** Whether one of `at` is a link. Throws for one that cannot be looked at. */
async function anyLink(at: readonly string[]): Promise<boolean> {
  const stats = await Promise.all(at.map(lookAt))
  return stats.some((s) => s.isSymbolicLink())
}

/**
 * The homes in `project`'s bots folder, or in the general one. A bot can write in a project, so a link there,
 * or on the way there, says nothing: it could close any folder to every other bot, or make the list of every
 * bot too long to start. A home behind a link is closed when the store or a session record names it.
 */
async function homesIn(
  bots: string,
  own: string,
  named: ReadonlySet<string>,
  project?: string
): Promise<string[]> {
  let at: string
  let entries: Dirent[]
  try {
    if (project) {
      const harnu = path.join(await fs.realpath(project), '.harnu')
      bots = path.join(harnu, 'bots')
      if (await anyLink([harnu, bots])) return []
    }
    at = await fs.realpath(bots)
    entries = await fs.readdir(at, { withFileTypes: true })
  } catch (e) {
    if (ABSENT.includes(errorCode(e))) return []
    if (holds(bots, own)) throw new Unlisted(bots)
    return [await nameOf(bots)]
  }
  const homes = entries.filter((e) => e.isDirectory()).map((e) => path.join(at, e.name))
  // One entry for the whole folder: homes can be committed, and then every worktree has them all.
  if (!holds(at, own)) return homes.length > 0 ? [at] : []
  if (homes.filter((p) => !named.has(p)).length > HOMES_LIMIT) throw new TooManyHomes(at)
  return homes
}

/**
 * Every home on the disk except `own` (a real path): a removed bot keeps its folder and its notes, and the
 * store may not name it. A place `own` is inside of is left out too, or the bot would lose its own notes.
 * `named` are the homes that are known already.
 */
export async function homesOnDisk(
  projects: Iterable<string>,
  own: string,
  named: Iterable<string> = []
): Promise<string[]> {
  const known = new Set([own, ...named])
  const found = await Promise.all([
    homesIn(path.dirname(generalHome('x')), own, known),
    ...[...new Set(projects)].map((p) => homesIn(path.join(p, '.harnu', 'bots'), own, known, p))
  ])
  return [...new Set(found.flat())].filter((p) => !holds(p, own))
}

/** Every folder Harnu knows: pinned, hidden, or with a session of Claude Code. */
export async function knownFolders(userData: string): Promise<string[]> {
  const file = path.join(userData, 'projects.json')
  let kept: unknown[] = []
  try {
    // Not `readUserProjects`, which answers with an empty list for a file it cannot read.
    const said = JSON.parse(await fs.readFile(file, 'utf8')) as {
      projects: { path: unknown }[]
      hiddenPaths?: unknown[]
    }
    kept = [...said.projects.map((p) => p.path), ...(said.hiddenPaths ?? [])]
  } catch (e) {
    if (errorCode(e) !== 'ENOENT') throw new Unlisted(file)
  }
  if (!kept.every((p) => typeof p === 'string')) throw new Unlisted(file)
  const seen = (await getFleetFolders()).map((f) => f.path)
  if (!lastScanOk()) throw new Unlisted(fleetProjectsRoot())
  return [...new Set([...kept, ...seen])]
}

// ---- Claude Code and Harnu -------------------------------------------------------------------

/** In Claude Code's configuration folder: what was said in sessions, and the keys of live ones. */
const CLAUDE_FOLDERS = [
  'projects',
  'backups',
  'file-history',
  'paste-cache',
  'image-cache',
  'plans',
  'tasks',
  'debug',
  'jobs',
  'sessions',
  'daemon',
  'ide'
]
const CONFIG = '.claude.json'
/** The files there that hold keys or prompts. A name that contains one of these is a copy of it. */
const CLAUDE_FILES = [
  '.credentials.json',
  'settings.json',
  'settings.local.json',
  'history.jsonl',
  CONFIG,
  '.config.json'
]
/** On macOS its sign-in is in here, and any command could ask for it by name. So is every other password. */
const KEYCHAINS = path.join('Library', 'Keychains')

/**
 * The operator's keys of SSH. Claude Code closes them to commands by itself, and not to its file tools
 * (measured, 2.1.358). Commands keep what holds no secret: `ssh` refuses every server without its list of
 * known ones, and git needs the public key to have the agent sign a commit.
 */
const SSH = '.ssh'
const KNOWN_SERVERS = ['known_hosts', 'known_hosts2']
/**
 * What makes the sandbox read a path it opens as a pattern, which opens the neighbours it matches too: nothing
 * escapes these (sandbox-runtime 0.0.84, and measured with 2.1.358, where `{`, `}` and `\\` stand for themselves).
 */
const PATTERN = /[*?[\]]/

/** What may not be in Harnu's data folder yet when a bot's session starts. */
const WRITTEN_LATER: readonly (readonly [string, CredentialPath['kind']])[] = [
  ['bot-sessions', 'folder'],
  ['bot-folders', 'file'],
  ['bot-gates', 'folder'],
  ['scheduler-runs', 'folder'],
  // The skills of every other session. With the doc-reader on, a file there holds the token of the Hook Bridge.
  ['skills', 'folder']
]

/** `name` in `dir` (a real path), and where it leads when it is a link: a rule is for a real path. */
async function placesOf(
  dir: string,
  name: string,
  kind?: CredentialPath['kind']
): Promise<CredentialPath[]> {
  const named = path.join(dir, name)
  const real = await nearestReal(named)
  const is =
    kind ?? ((await fs.stat(named).catch(() => null))?.isDirectory() ? ('folder' as const) : 'file')
  return [...new Set([named, real])].map((p) => ({ path: p, kind: is }))
}

/** The files of `names` in `dir`, there or not, and every copy of one that is there. */
async function filesIn(dir: string, names: readonly string[]): Promise<CredentialPath[]> {
  const copies = (await entriesOf(dir)).map((e) => e.name)
  const all = new Set([...names, ...copies.filter((n) => names.some((f) => n.includes(f)))])
  return (await Promise.all([...all].map((n) => placesOf(dir, n)))).flat()
}

/** What OpenSSH, PEM and PuTTY write in a private key. */
const KEY = /PRIVATE KEY|PuTTY-User-Key-File/

/**
 * Whether commands may read this file of `~/.ssh`. What is opened wins over everything closed, so its name is not
 * enough: a link or a folder with it can lead to a private key, and `ssh-keygen -f id.pub` writes one there. One
 * put there after this look, during a session, is the operator's doing: a bot's commands cannot write or rename
 * in a folder they may not read (measured, 2.1.358, also with `~/.ssh` inside the bot's project).
 */
async function holdsNoKey(at: string): Promise<boolean> {
  try {
    const file = await openPlain(at, NOT_A_LINK)
    if (!file) return false
    try {
      return !KEY.test(await file.readFile('latin1'))
    } finally {
      await file.close()
    }
  } catch {
    return false
  }
}

/** Every link in `dir` and in its real subfolders. A folder that cannot be listed is closed with `~/.ssh`. */
async function linksIn(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch((): Dirent[] => [])
  const found = await Promise.all(
    entries.map(async (e) => {
      const at = path.join(dir, e.name)
      return e.isDirectory() ? linksIn(at) : e.isSymbolicLink() ? [at] : []
    })
  )
  return found.flat()
}

/** Files directly in one folder that are looked at. More, and the session does not start. */
export const WIDE_LIMIT = 10_000
const AT_ONCE = 16
/** A key stands at the start of its file, or after a few certificates. */
const HEAD = 64 * 1024
/**
 * Whether the file starts as a private key does, or cannot be read. One that is gone, or no plain file any more, is
 * not listed: the sandbox follows a link, and would close what a bot has it lead to.
 */
async function startsAsKey(at: string): Promise<boolean> {
  try {
    const file = await openPlain(at, NOT_A_LINK)
    if (!file) return false
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(HEAD), 0, HEAD, 0)
      return KEY.test(buffer.toString('latin1', 0, bytesRead))
    } finally {
      await file.close()
    }
  } catch (e) {
    return !['ENOENT', 'ELOOP'].includes(errorCode(e) ?? '')
  }
}
/** The plain files directly in `dir`, where `link` leads, that hold a private key. */
async function keysIn(dir: string, link: string): Promise<string[]> {
  const files = (await entriesOf(dir)).filter((e) => e.isFile()).map((e) => path.join(dir, e.name))
  if (files.length > WIDE_LIMIT) throw new TooManyFiles(dir, link)
  const keys: string[] = []
  const left = files.values()
  const look = async (): Promise<void> => {
    for (const f of left) if (await startsAsKey(f)) keys.push(f)
  }
  await Promise.all(Array.from({ length: AT_ONCE }, look))
  return keys
}

/**
 * What the links in `~/.ssh` lead to: files, and folders whole. A folder that holds one of `needs` cannot be
 * closed, or the bot could not work, so there only the private keys directly in it are. A link further on that lies
 * where a bot may write is not followed: the bot could have the programs of every other bot closed with it.
 * `named` is `dir`, the real folder, as the operator knows it.
 */
async function ledTo(
  links: readonly string[],
  dir: string,
  named: string,
  needs: readonly string[],
  mayWrite: readonly string[]
): Promise<PrivatePath[]> {
  // No bot can write in `~/.ssh` itself, also not in a project that holds it.
  const madeByBot = (at: string, isLink: boolean): boolean =>
    isLink && !holds(dir, at) && inOneOf(mayWrite, at)
  const real = await Promise.all(
    links.map(async (l) => {
      const at = await leadsTo(l, madeByBot).catch(() => null)
      return at === null ? null : fs.realpath(l).catch(() => null)
    })
  )
  const list: PrivatePath[] = []
  for (const [i, at] of real.entries()) {
    if (at === null || holds(dir, at) || real.indexOf(at) !== i) continue
    const is = await fs.stat(at).catch(() => null)
    const wide = at === path.sep || needs.some((p) => holds(at, p))
    if (is?.isFile()) list.push({ path: at, kind: 'file' })
    else if (is?.isDirectory() && !wide) list.push({ path: at, kind: 'folder' })
    else if (is?.isDirectory()) {
      const keys = await keysIn(at, path.join(named, path.relative(dir, links[i])))
      list.push(...keys.map((p) => ({ path: p, kind: 'file' as const })))
    }
  }
  return list
}

/** `~/.ssh`, and where the links in it lead: people keep keys elsewhere and link them. */
async function sshFiles(
  home: string,
  needs: readonly string[],
  mayWrite: readonly string[]
): Promise<PrivatePath[]> {
  const folders = await placesOf(home, SSH, 'folder')
  const dir = folders[folders.length - 1].path
  // The folder is closed whole, so one that cannot be listed stops nothing.
  const names = await fs.readdir(dir).catch(() => [])
  const named = names.filter((n) => KNOWN_SERVERS.includes(n) || n.endsWith('.pub'))
  const free = await Promise.all(named.map((n) => holdsNoKey(path.join(dir, n))))
  // The sandbox follows a link and then reads what it got, so either path counts for both.
  const odd = folders.some((p) => PATTERN.test(p.path))
  const opens = named.filter((n, i) => free[i] && !odd && !PATTERN.test(n))
  const led = await ledTo(await linksIn(dir), dir, folders[0].path, needs, mayWrite)
  return [...folders.map((p) => ({ ...p, opens })), ...led]
}

/**
 * Claude Code's private files, the operator's keys of SSH, and everything in Harnu's data folder but the
 * skills of bots' sessions. `configDir` is `CLAUDE_CONFIG_DIR`; the usual folder stays closed with it. What stays readable there is what holds
 * instructions: `CLAUDE.md`, rules, skills, agents, commands and plugins. `needs` are real paths of the
 * folders the session works in, which no link in `~/.ssh` may close.
 */
export async function privateFiles(input: {
  userData: string
  configDir?: string
  needs?: readonly string[]
  /**
   * Real paths of the folders where a bot can really write, and no wider: a link of the operator's that lies in one
   * is not followed, and the key behind it stays open.
   */
  mayWrite?: readonly string[]
}): Promise<PrivatePath[]> {
  const home = await nearestReal(homedir())
  const usual = path.dirname(fleetProjectsRoot())
  const configs = new Set(
    await Promise.all([usual, ...(input.configDir ? [input.configDir] : [])].map(nearestReal))
  )
  const data = await nearestReal(input.userData)
  const inData = (await entriesOf(data)).map((e) => e.name).filter((n) => n !== BOT_SKILLS)
  const lists = await Promise.all([
    filesIn(home, [CONFIG]),
    placesOf(home, KEYCHAINS, 'folder'),
    sshFiles(
      home,
      [home, ...configs, path.join(data, BOT_SKILLS), ...SANDBOX_TEMP, ...(input.needs ?? [])],
      [...SANDBOX_TEMP, ...(input.mayWrite ?? [])]
    ),
    ...[...configs].flatMap((dir) => [
      filesIn(dir, CLAUDE_FILES),
      ...CLAUDE_FOLDERS.map((n) => placesOf(dir, n, 'folder'))
    ]),
    ...inData.map((n) => placesOf(data, n)),
    ...WRITTEN_LATER.map(([n, kind]) => placesOf(data, n, kind))
  ])
  const seen = new Set<string>()
  return lists.flat().filter((p) => !seen.has(p.path) && seen.add(p.path))
}
