/**
 * What no session of a bot may read (ADR-0030, contracts §3): the homes of other bots, Claude Code's
 * private files and Harnu's data folder, as they are on the disk now. `gate-core.ts` is pure and turns the
 * list into rules, so the looking is here, and it is done again at every start, resume and fork.
 *
 * A list that is short without a word would leave a file open, so whatever cannot be listed throws
 * {@link Unlisted}, and the session does not start. The one exception is the bots folder of another project,
 * which may be on a disk that is away or that macOS keeps Harnu out of: it is closed whole instead, or one
 * such project would stop every bot.
 */

import { promises as fs, type Dirent } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { fleetProjectsRoot, getFleetFolders, lastScanOk } from '../fleet-model'
import type { CredentialPath } from '../mcp/credential-files'
import { generalHome, nearestReal } from './files'

const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code
/** A place that could not be listed, so the list would be short. */
export class Unlisted extends Error {
  constructor(readonly path: string) {
    super(`cannot be listed: ${path}`)
  }
}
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

/**
 * The homes in `project`'s bots folder, or in the general one. A bot can write in a project, so a link it
 * planted there counts only when it leads to a home: else it could close any folder to every other bot.
 */
async function homesIn(bots: string, own: string, project?: string): Promise<string[]> {
  let at: string
  let entries: Dirent[]
  let inPlace = true
  try {
    at = await fs.realpath(bots)
    entries = await fs.readdir(at, { withFileTypes: true })
    if (project) inPlace = at === path.join(await fs.realpath(project), '.harnu', 'bots')
  } catch (e) {
    if (ABSENT.includes(errorCode(e))) return []
    if (holds(bots, own)) throw new Unlisted(bots)
    return [bots]
  }
  // One entry for the whole folder: homes can be committed, and then every worktree has them all.
  const whole = inPlace && !holds(at, own) && entries.some((e) => e.isDirectory())
  const homes = await Promise.all(
    entries.map(async (e): Promise<string[]> => {
      const named = path.join(at, e.name)
      if (e.isDirectory() && inPlace) return [named]
      if (!e.isDirectory() && !e.isSymbolicLink()) return []
      const real = await fs.realpath(named).catch(() => null)
      const rules = real && (await fs.stat(path.join(real, 'bot.md')).catch(() => null))
      return real && rules ? [...new Set([named, real])] : []
    })
  )
  return [...(whole ? [at] : []), ...homes.flat().filter((p) => !whole || !holds(at, p))]
}

/**
 * Every home on the disk except `own` (a real path): a removed bot keeps its folder and its notes, and no
 * store names it any more. A place `own` is inside of is left out too, or the bot would lose its own notes.
 */
export async function homesOnDisk(projects: Iterable<string>, own: string): Promise<string[]> {
  const found = await Promise.all([
    homesIn(path.dirname(generalHome('x')), own),
    ...[...new Set(projects)].map((p) => homesIn(path.join(p, '.harnu', 'bots'), own, p))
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

/** Claude Code's instructions and tools for a session, staged by Harnu: the only part a bot reads. */
const SKILLS = 'skills'
/** What Harnu writes in its data folder only once a bot's first session starts, or ends. */
const WRITTEN_LATER: readonly (readonly [string, CredentialPath['kind']])[] = [
  ['bot-sessions', 'folder'],
  ['bot-folders', 'file'],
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
 * Claude Code's private files and everything in Harnu's data folder but the skills. `configDir` is
 * `CLAUDE_CONFIG_DIR`; the usual folder stays closed with it. What stays readable there is what holds
 * instructions: `CLAUDE.md`, rules, skills, agents, commands and plugins.
 */
export async function privateFiles(input: {
  userData: string
  configDir?: string
}): Promise<CredentialPath[]> {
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
