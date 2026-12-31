/**
 * Whether the operator trusts a folder, asked of Codex itself (T545 F5, ac-8 and ac-9).
 *
 * A `thread/start` that may write in a folder Codex does not know saves the folder as trusted, with no
 * question, and the settings of that project can run code from then on. Codex has no request that says
 * whether it trusts a folder. So before such a start a second Codex runs for a moment, in a home of
 * Harnu's own whose config has only the operator's list of projects and, outside git, their
 * `project_root_markers`, as `config/read` gives them. What that one makes of the folder is what the operator's would: which
 * repository a worktree belongs to is Codex's to work out, never Harnu's.
 *
 * It rests on what 0.180.0 does and no document says (`contract/contract.ts`, the `trust-shows-*` pins).
 * So each time it is first asked about a folder nobody trusts, and unless every answer is the expected
 * one, nothing that writes starts. That folder is a repository of its own and the question goes without
 * the markers, so nothing above Harnu's data folder, such as a home folder under git, has a say in it.
 *
 * Between the answer and the start are a few milliseconds in which the operator could take the trust
 * away or replace the folder: that is not seen.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { access, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { AdapterContext, Posture, ServerSpec } from '../../../shared/agent-adapter'
import type { CodexAsk } from './listing'
import type { ServerLoan } from './borrowed-server'
import { CODEX_PROVIDER_ID } from './provider-id'
import { CodexRpcError } from './rpc-client'
import { codexServerSpec, codexSocketDir } from './server-spec'

export interface TrustQuestion {
  cwd: string
  posture: Posture | undefined
  /** `config/read` of the operator's own Codex for this folder. */
  config(): Promise<unknown>
  /** The same with no project's settings in it. */
  configOfUser(): Promise<unknown>
}

export interface FolderTrust {
  /** Resolves when a new session may start here; rejects with what to do, for the operator. */
  check(question: TrustQuestion): Promise<void>
  /** Remove what a crash of Harnu left in its data folder. */
  clear(dataDir: string): void
  /** End the questions that run. Resolves when their servers and folders are gone. */
  stop(): Promise<void>
}

export interface FolderTrustDeps {
  host(): AdapterContext | null
  bin(): Promise<string>
  /** Run `use` against a server that is let go of afterwards, whatever happens. */
  lend: ServerLoan
}

/** Where Harnu offers read-only, it says what that leaves open (the operator's decision, stp-10). */
const READ_ONLY_STARTS =
  'A read-only session starts as it is; commands you saved "don\'t ask again" for can still write there.'
const NOT_TRUSTED = (project: string): string =>
  `Codex CLI does not trust ${project} yet, so Harnu did not start the session. ` +
  'Open a terminal in that folder, run "codex" once and answer its question, then start the session again.'
/** A table of the operator's `config.toml`, or several. */
const entries = (folders: string[]): string =>
  folders.map((folder) => `[projects.${tomlString(folder)}]`).join(' and ')
const BELOW_MARKER = (folder: string, others: string[]): string =>
  `Codex CLI does not trust ${folder} yet, so Harnu did not start the session. project_root_markers in Codex CLI's ` +
  'settings makes that folder a part of a bigger project, where "codex" asks only about the whole. Add ' +
  `${entries([folder, ...others])} with trust_level = "trusted" to Codex CLI's config.toml, then start the session again.`
const UNTRUSTED = (project: string): string =>
  `Codex CLI's settings mark ${project} as untrusted, so Harnu did not start a session that can write there. ` +
  "To allow it, change that project's trust_level in Codex CLI's config.toml. " +
  READ_ONLY_STARTS
const NO_METHOD =
  'Harnu cannot check which folders are trusted with this Codex CLI, or with the settings this computer has for ' +
  'every user, so it starts no Codex session that can write. ' +
  READ_ONLY_STARTS
const CANNOT_TELL =
  'Harnu could not find out whether Codex CLI trusts this folder, so it did not start the session. ' +
  'Try again. ' +
  READ_ONLY_STARTS

const UNREADABLE =
  "Harnu could not find out whether Codex CLI trusts this folder, because Codex CLI's settings cannot be read. " +
  'Check its config.toml, then start the session again.'
const PROJECT_UNREADABLE = (files: string[]): string =>
  'Harnu could not find out whether Codex CLI trusts this folder, because Codex CLI cannot read the settings of a ' +
  `project it trusts. Check ${files.join(' and ')}, then start the session again.`

const PARTLY = (left: string[]): string =>
  'Codex CLI does not trust every .codex folder that counts here, so Harnu did not start a session that can write. ' +
  "To start it, trust the rest too: in Codex CLI's config.toml, " +
  `${entries(left)} needs trust_level = "trusted". ` +
  READ_ONLY_STARTS

/** An answer nobody has seen before. */
class Unclear extends Error {
  override name = 'Unclear'
}
/** The operator's settings have something Codex cannot read, or that is not what it should be. */
class Unreadable extends Error {
  override name = 'Unreadable'
  /** `files`: the projects' own that it can be, where it is not in the operator's. */
  constructor(readonly files: string[] = []) {
    super()
  }
}
const unclear = (): Error => new Unclear('Codex gave an answer Harnu does not know.')

type Table = Record<string, unknown>
const isTable = (v: unknown): v is Table => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The operator's list, by folder. Null: an entry without a level. */
type TrustList = Record<string, 'trusted' | 'untrusted' | null>

function listIn(answer: unknown): TrustList {
  const config = isTable(answer) ? answer.config : undefined
  if (!isTable(config)) throw unclear()
  const projects = config.projects ?? {}
  if (!isTable(projects)) throw unclear()
  return Object.fromEntries(
    Object.entries(projects).map(([path, entry]) => {
      const level = isTable(entry) ? (entry.trust_level ?? null) : undefined
      if (level !== null && level !== 'trusted' && level !== 'untrusted') throw unclear()
      return [path, level]
    })
  )
}

/**
 * The operator's `project_root_markers`, or undefined when Codex's default counts. The highest layer that
 * is not a project's: Codex ignores theirs, though the settings it reports have it.
 */
function markersIn(answer: unknown): string[] | undefined {
  const layers = isTable(answer) ? answer.layers : undefined
  if (!Array.isArray(layers)) throw unclear()
  for (const { name, config } of layers.filter(isTable)) {
    if (!isTable(config) || (isTable(name) && name.type === 'project')) continue
    const value = config.project_root_markers ?? null
    if (value === null) continue
    if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value
    throw new Unreadable()
  }
  return undefined
}

interface ProjectLayer {
  /** The folder whose `.codex` it is, when Codex says so. */
  folder: string | null
  /** Why Codex leaves its settings out, or null. */
  why: string | null
}

/** The `.codex` folders that count here. */
function projectLayers(answer: unknown): ProjectLayer[] {
  const layers = isTable(answer) ? answer.layers : undefined
  if (!Array.isArray(layers)) throw unclear()
  return layers.flatMap((layer: unknown) => {
    if (!isTable(layer) || !isTable(layer.name)) throw unclear()
    if (layer.name.type !== 'project') return []
    const why = layer.disabledReason ?? null
    if (why !== null && typeof why !== 'string') throw unclear()
    const at = layer.name.dotCodexFolder
    return [{ folder: typeof at === 'string' && isAbsolute(at) ? dirname(at) : null, why }]
  })
}

/**
 * Whether the session could write: always, only where the operator trusts the folder (Codex's own
 * default), or never. What is not known to be read-only counts as writing.
 */
function writes(posture: Posture | undefined, config: unknown): 'always' | 'if-trusted' | 'never' {
  if (posture) return posture === 'read-only' ? 'never' : 'always'
  const own = isTable(config) ? config.config : undefined
  if (!isTable(own)) throw unclear()
  const [mode, profile] = [own.sandbox_mode ?? null, own.default_permissions ?? null]
  if (mode === null && profile === null) return 'if-trusted'
  const reads =
    (mode === 'read-only' || mode === null) && (profile === ':read-only' || profile === null)
  return reads ? 'never' : 'always'
}

/** TOML's basic strings are JSON's, except that DEL must be escaped too. */
const tomlString = (s: string): string => JSON.stringify(s).replaceAll('\u007f', '\\u007f')

/**
 * With an empty home Codex fetches plugins, reads the login shell's profile and opens a connection to
 * its model as soon as a thread starts. These settings keep it from all three; none bears on trust.
 */
const QUIET = `model_provider = "none"
[model_providers.none]
name = "none"
base_url = "http://127.0.0.1:1"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
[features]
plugins = false
shell_snapshot = false
`

const configOf = (list: TrustList, markers: string[] | undefined): string =>
  (markers ? `project_root_markers = [${markers.map(tomlString).join(',')}]\n` : '') +
  QUIET +
  Object.entries(list)
    .map(
      ([path, level]) =>
        `[projects.${tomlString(path)}]\n${level ? `trust_level = "${level}"\n` : ''}`
    )
    .join('')

/** The name of the folder to trust, in Codex's own words for a project it left out. */
const ADD_TO_TRUST = / add (.+) as a trusted project in /

type Trust = 'trusted' | 'untrusted' | 'unknown'

interface Questions {
  write(list: TrustList): Promise<void>
  read(cwd: string): Promise<unknown>
  says(cwd: string): Promise<Trust>
  unloaded(cwd: string, list: TrustList): Promise<Trust>
  saved(cwd: string): Promise<string | null>
  project(cwd: string): Promise<string | null>
}

/** The questions, put to a second Codex whose config is the file `write` replaces. */
function questionsTo(ask: CodexAsk, write: (list: TrustList) => Promise<void>): Questions {
  const read = (cwd: string): Promise<unknown> => ask('config/read', { cwd, includeLayers: true })

  /** What a start here would be, with no wish of Harnu's. */
  async function says(cwd: string): Promise<Trust> {
    const answer = await ask<unknown>('thread/start', { cwd, ephemeral: true })
    const { sandbox, approvalPolicy } = isTable(answer) ? answer : {}
    const kind = `${isTable(sandbox) ? String(sandbox.type) : ''} ${String(approvalPolicy)}`
    if (kind === 'workspaceWrite on-request') return 'trusted'
    if (kind === 'workspaceWrite untrusted') return 'untrusted'
    if (kind === 'readOnly on-request') return 'unknown'
    throw unclear()
  }

  /**
   * The same where settings of the project's own count, which a start would load, programs included. So
   * the list goes in with no trust in it: first each "trusted" as "untrusted" and the rest without a
   * level, then only what is marked untrusted. An entry without a level still hides the one above it.
   */
  async function unloaded(cwd: string, list: TrustList): Promise<Trust> {
    for (const level of ['trusted', 'untrusted'] as const) {
      const only = Object.entries(list).map(([p, l]) => [p, l === level ? 'untrusted' : null])
      await write(Object.fromEntries(only) as TrustList)
      const said = await says(cwd)
      if (said === 'trusted') throw unclear()
      if (said === 'untrusted') return level
    }
    return 'unknown'
  }

  /** The folder a start that may write saves as trusted, seen by letting this Codex do it. */
  async function saved(cwd: string): Promise<string | null> {
    await write({})
    await ask('thread/start', { cwd, ephemeral: true, sandbox: 'workspace-write' })
    const paths = Object.keys(listIn(await read(cwd)))
    if (paths.length > 1) throw unclear()
    return paths[0] ?? null
  }

  /**
   * The folder the operator has to trust for a session in `cwd`, or null when there is nothing to trust.
   * Where the project has settings of its own no start is tried: it would load them, programs included.
   */
  async function project(cwd: string): Promise<string | null> {
    await write({})
    const [layer] = projectLayers(await read(cwd))
    if (!layer) return saved(cwd)
    const { why } = layer
    const named = why && ADD_TO_TRUST.exec(why)?.[1]
    // Running codex in the folder itself asks about the right project too.
    return named && isAbsolute(named) ? named : cwd
  }

  return { write, read, says, unloaded, saved, project }
}

/** Codex's own markers, when the operator names none. */
const GIT = ['.git']

/** This folder and those above it, the nearest first. */
function* upFrom(folder: string): Generator<string> {
  for (let at = folder; ; at = dirname(at)) {
    yield at
    if (dirname(at) === at) return
  }
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

/** The nearest folder, from this one up, that has one of these in it. */
async function markedFrom(folder: string, markers: string[]): Promise<string | null> {
  for (const at of upFrom(folder)) {
    for (const marker of markers) {
      const path = resolve(at, marker)
      if (!(await exists(path))) continue
      // Codex saves nothing for a `.git` folder without a HEAD: it is no repository.
      const folderOfGit = marker === '.git' && (await stat(path)).isDirectory()
      if (!folderOfGit || (await exists(join(path, 'HEAD')))) return at
    }
  }
  return null
}

/** The files of the settings that are no project's. */
function ownFiles(answer: unknown): string[] {
  const layers = isTable(answer) && Array.isArray(answer.layers) ? answer.layers : []
  return layers.flatMap((layer: unknown) => {
    const name = isTable(layer) && isTable(layer.name) ? layer.name : {}
    return name.type !== 'project' && typeof name.file === 'string' ? [name.file] : []
  })
}

/**
 * The projects' settings files, from this folder up, that `message` can be about. `readable`: what Codex
 * says without a project, so no file in there is the one.
 */
async function projectFiles(folder: string, message: string, readable: unknown): Promise<string[]> {
  const real = (path: string): Promise<string> => realpath(path).catch(() => path)
  const own = await Promise.all(ownFiles(readable).map(real))
  const files: string[] = []
  for (const at of upFrom(folder)) {
    const file = join(at, '.codex', 'config.toml')
    if ((await exists(file)) && !own.includes(await real(file))) files.push(file)
  }
  const named = files.filter((file) => message.includes(file))
  return named.length > 0 ? named : files
}

/** The folders of these whose `.codex` the operator's Codex does not count: it is its own home. */
async function codexHomes(layers: ProjectLayer[], operators: unknown): Promise<string[]> {
  const real = (at: string): Promise<string> =>
    realpath(join(at, '.codex')).catch(() => join(at, '.codex'))
  const folders = (of: ProjectLayer[]): string[] => of.flatMap(({ folder }) => folder ?? [])
  const known = await Promise.all(folders(projectLayers(operators)).map(real))
  const all = await Promise.all(folders(layers).map(async (at) => ({ at, is: await real(at) })))
  return all.filter(({ is }) => !known.includes(is)).map(({ at }) => at)
}

const FOLDER = /^trust-[0-9a-f]{8}$/

/** Whether this Codex answers as Harnu expects about a folder that nobody trusts. */
async function expected({ read, says, saved }: Questions, control: string): Promise<boolean> {
  try {
    const layers = projectLayers(await read(control))
    if (layers.length !== 1 || layers[0].why === null) return false
    return (await says(control)) === 'unknown' && (await saved(control)) === control
  } catch (err) {
    if (err instanceof Unclear) return false
    throw err
  }
}

/** What stops a start in `cwd` that could write, if anything. `operators`: what their own Codex says. */
async function verdict(
  to: Questions,
  o: {
    cwd: string
    list: TrustList
    operators: unknown
    always: boolean
    /** The operator's own, where they count: outside git. */
    markers: string[] | undefined
  }
): Promise<string | undefined> {
  const { cwd, list } = o
  const layers = projectLayers(await to.read(cwd))
  const homes = await codexHomes(layers, o.operators)
  const left = layers.filter(({ folder, why }) => why !== null && !homes.includes(folder ?? ''))
  const leftOut = (): string[] => {
    const folders = left.flatMap(({ folder }) => folder ?? [])
    if (folders.length < left.length) throw unclear()
    return folders
  }
  const loads = layers.some(({ why }) => why === null)
  // Asking on would load the settings of the part that is trusted.
  if (loads && left.length > 0) return PARTLY(leftOut())
  // A `.codex` counts by the trust of the folder it is in, or of its worktree. What a start saves goes by
  // the trust of `cwd` itself and of its repository.
  const said = loads ? await to.unloaded(cwd, list) : await to.says(cwd)
  if (said === 'trusted') return left.length > 0 ? PARTLY(leftOut()) : undefined
  if (said === 'untrusted') {
    // The mark on the folder itself counts before the one on its repository.
    const marked = list[cwd] === 'untrusted' ? cwd : await to.project(cwd)
    return UNTRUSTED(marked ?? cwd)
  }
  // Left to itself Codex starts read-only here.
  if (!o.always) return undefined
  // The operator's Codex sees no project where only its own home is; this one, with another home, does.
  const isCodexHome = layers.length > 0 && projectLayers(o.operators).length === 0
  const marked = await markedFrom(cwd, o.markers ?? GIT)
  if (isCodexHome && marked === null) return undefined
  const project = await to.project(cwd)
  if (project === null) return undefined
  if (!o.markers || marked === null || marked === cwd) return NOT_TRUSTED(project)
  // The settings above it are not trusted by the folder's own entry.
  return BELOW_MARKER(
    cwd,
    leftOut().filter((folder) => folder !== cwd)
  )
}

export function createFolderTrust(deps: FolderTrustDeps): FolderTrust {
  /** The questions that run, each until its server and its folder are gone. */
  const running = new Set<{ end: AbortController; gone: Promise<void> }>()

  /** Run `use` against a second Codex that has the operator's list, and the markers each question is given. */
  async function withSecond<T>(
    list: TrustList,
    use: (to: (markers: string[] | undefined) => Questions, control: string) => Promise<T>
  ): Promise<T> {
    const host = deps.host()
    if (!host) throw unclear()
    const bin = await deps.bin()
    const name = `trust-${randomUUID().slice(0, 8)}`
    const root = join(codexSocketDir(host.dataDir), name)
    const [codexHome, home, control] = ['codex', 'home', 'control'].map((d) => join(root, d))
    const file = join(codexHome, 'config.toml')
    const end = new AbortController()
    const spec = (socketPath: string): ServerSpec => {
      const key = `${CODEX_PROVIDER_ID}:${name}`
      const base = codexServerSpec({ bin, key, cwd: control, socketPath })
      const env = { HOME: home, CODEX_HOME: codexHome }
      return { ...base, process: { ...base.process, env }, ownEnv: true }
    }
    // In one go with the loan, which removes them: `control` looks like a project with settings.
    try {
      for (const dir of [codexHome, home, join(control, '.git'), join(control, '.codex')]) {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
      }
      // Without a HEAD Codex would go by a repository above it, such as a home folder under git.
      writeFileSync(join(control, '.git', 'HEAD'), 'ref: refs/heads/main\n', { mode: 0o600 })
      writeFileSync(file, configOf(list, undefined), { mode: 0o600 })
    } catch (err) {
      rmSync(root, { recursive: true, force: true })
      throw err
    }
    const loan = deps.lend({ host, holder: 'trust', spec, signal: end.signal }, async (ask) =>
      use(
        (markers) => questionsTo(ask, (l) => writeFile(file, configOf(l, markers))),
        await realpath(control)
      )
    )
    const one = {
      end,
      gone: loan.gone.then(() => {
        // In one go: when Harnu quits, nothing later may run.
        rmSync(root, { recursive: true, force: true })
        running.delete(one)
      })
    }
    running.add(one)
    return loan.answer
  }

  async function check(question: TrustQuestion): Promise<string | undefined> {
    const { cwd, posture } = question
    if (posture === 'read-only') return undefined
    const operators = await question.config().catch(async (err: unknown) => {
      if (!(err instanceof CodexRpcError && err.code === 'RPC_ERROR')) throw err
      // It answered: a line it cannot read. Asking again would not help. Without the project it can say
      // whether that is in the operator's own file.
      const readable = await question.configOfUser().catch(() => null)
      if (readable === null) throw new Unreadable()
      throw new Unreadable(await projectFiles(await realpath(cwd), err.message, readable))
    })
    const how = writes(posture, operators)
    if (how === 'never') return undefined
    const list = listIn(operators)
    const own = markersIn(operators)
    const folder = await realpath(cwd)
    // In git Codex goes by the repository, whatever the markers.
    const markers = (await markedFrom(folder, GIT)) === null ? own : undefined
    const stop = await withSecond(list, async (to, control) => {
      if (!(await expected(to(undefined), control))) return NO_METHOD
      const ofFolder = to(markers)
      await ofFolder.write(list)
      return verdict(ofFolder, { cwd: folder, list, operators, markers, always: how === 'always' })
    })
    if (stop === undefined && (await realpath(cwd)) !== folder) throw unclear()
    return stop
  }

  return {
    async check(question) {
      const stop = await check(question).catch((err: unknown) => {
        // Its message can name the operator's folders or quote their config.
        const what = err instanceof CodexRpcError ? err.code : (err as Error).name
        deps.host()?.log.warn(`[codex] could not tell whether a folder is trusted (${what})`)
        if (!(err instanceof Unreadable)) return CANNOT_TELL
        return err.files.length > 0 ? PROJECT_UNREADABLE(err.files) : UNREADABLE
      })
      if (stop !== undefined) throw new Error(stop)
    },
    clear(dataDir) {
      const parent = codexSocketDir(dataDir)
      let names: string[] = []
      try {
        names = readdirSync(parent)
      } catch {
        return // no session ran here yet
      }
      for (const name of names.filter((n) => FOLDER.test(n))) {
        rmSync(join(parent, name), { recursive: true, force: true })
      }
    },
    async stop() {
      for (const { end } of running) end.abort()
      await Promise.all([...running].map((r) => r.gone))
    }
  }
}
