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
import type { PrivatePath } from './gate-core'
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

/** Claude Code's instructions and tools for a session, staged by Harnu: the only part a bot reads. */
const SKILLS = 'skills'
/** What Harnu writes in its data folder only once a bot's first session starts, or ends. */
const WRITTEN_LATER: readonly (readonly [string, CredentialPath['kind']])[] = [
  ['bot-sessions', 'folder'],
  ['bot-folders', 'file'],
  ['bot-gates', 'folder'],
  ['scheduler-runs', 'folder']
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

/**
 * Whether commands may read this file of `~/.ssh`. What is opened wins over everything closed, so its name is not
 * enough: a link or a folder with it can lead to a private key, and `ssh-keygen -f id.pub` writes one there. One
 * put there after this look, during a session, is the operator's doing: a bot's commands cannot write or rename
 * in a folder they may not read (measured, 2.1.358, also with `~/.ssh` inside the bot's project).
 */
async function holdsNoKey(at: string): Promise<boolean> {
  try {
    return (await fs.lstat(at)).isFile() && !(await fs.readFile(at, 'utf8')).includes('PRIVATE KEY')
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

/** No key is larger. */
const KEY_LIMIT = 1024 * 1024
/** The plain files directly in `dir` that hold a private key. */
async function keysIn(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch((): Dirent[] => [])
  const files = entries.filter((e) => e.isFile()).map((e) => path.join(dir, e.name))
  const held = await Promise.all(
    files.map(async (f) => {
      const size = (await fs.stat(f).catch(() => null))?.size ?? 0
      return size > 0 && size <= KEY_LIMIT && !(await holdsNoKey(f))
    })
  )
  return files.filter((_, i) => held[i])
}

/**
 * What a link in `~/.ssh` leads to: a file, or a folder whole. A folder that holds one of `needs` cannot be
 * closed, or the bot could not work, so there only the private keys directly in it are.
 */
async function ledTo(link: string, dir: string, needs: readonly string[]): Promise<PrivatePath[]> {
  const real = await fs.realpath(link).catch(() => null)
  if (real === null || holds(dir, real)) return []
  const is = await fs.stat(real).catch(() => null)
  const file = (p: string): PrivatePath => ({ path: p, kind: 'file' })
  if (is?.isFile()) return [file(real)]
  if (!is?.isDirectory()) return []
  const wide = real === path.sep || needs.some((p) => holds(real, p))
  return wide ? (await keysIn(real)).map(file) : [{ path: real, kind: 'folder' }]
}

/** `~/.ssh`, and where the links in it lead: people keep keys elsewhere and link them. */
async function sshFiles(home: string, needs: readonly string[]): Promise<PrivatePath[]> {
  const folders = await placesOf(home, SSH, 'folder')
  const dir = folders[folders.length - 1].path
  // The folder is closed whole, so one that cannot be listed stops nothing.
  const names = await fs.readdir(dir).catch(() => [])
  const named = names.filter((n) => KNOWN_SERVERS.includes(n) || n.endsWith('.pub'))
  const free = await Promise.all(named.map((n) => holdsNoKey(path.join(dir, n))))
  // The sandbox follows a link and then reads what it got, so either path counts for both.
  const odd = folders.some((p) => PATTERN.test(p.path))
  const opens = named.filter((n, i) => free[i] && !odd && !PATTERN.test(n))
  const led = await Promise.all((await linksIn(dir)).map((l) => ledTo(l, dir, needs)))
  return [...folders.map((p) => ({ ...p, opens })), ...led.flat()]
}

/**
 * Claude Code's private files, the operator's keys of SSH, and everything in Harnu's data folder but the
 * skills. `configDir` is `CLAUDE_CONFIG_DIR`; the usual folder stays closed with it. What stays readable there is what holds
 * instructions: `CLAUDE.md`, rules, skills, agents, commands and plugins. `needs` are real paths of the
 * folders the session works in, which no link in `~/.ssh` may close.
 */
export async function privateFiles(input: {
  userData: string
  configDir?: string
  needs?: readonly string[]
}): Promise<PrivatePath[]> {
  const home = await nearestReal(homedir())
  const usual = path.dirname(fleetProjectsRoot())
  const configs = new Set(
    await Promise.all([usual, ...(input.configDir ? [input.configDir] : [])].map(nearestReal))
  )
  const data = await nearestReal(input.userData)
  const inData = (await entriesOf(data)).map((e) => e.name).filter((n) => n !== SKILLS)
  const lists = await Promise.all([
    filesIn(home, [CONFIG]),
    placesOf(home, KEYCHAINS, 'folder'),
    sshFiles(home, [home, ...configs, path.join(data, SKILLS), ...(input.needs ?? [])]),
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
