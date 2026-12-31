/**
 * Automations P8 S-3: which bot a session belongs to, and the one way a bot's session starts (spec "Which
 * session is a bot's", contracts §3 and §4). A routine, a Talk and a child all come through
 * {@link prepareBotSession}, on a start, a resume and a fork, so none of them can miss the gate.
 *
 * Everything here fails closed: what is missing, unreadable or unexpected gives a {@link BotRefusal}, and
 * the caller starts nothing and shows why.
 *
 * The record of a session is `<userData>/bot-sessions/<bot id>/<record id>.json`, with the ids of its
 * sessions in `<record id>.starts`, one JSON line each. The gate's own `SessionStart` hook appends to it, so
 * a `/clear`, a `/resume` or a fork inside a session is noted with the Hook Bridge down too. Harnu writes
 * the id it minted there before the spawn: a hook that never ran cannot leave a session unknown.
 */

import { app } from 'electron'
import { constants, promises as fs, type Dirent } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { atomicWriteFile } from '../mcp/atomic-write'
import { botVerbs, type BotScope, type Scope } from '../mcp/scope'
import { spawnedSessionId } from '../mcp/session-boot'
import { NOT_A_LINK, readPlain } from '../plain-file'
import { runFile } from '../spawn-runner'
import type { StoredAutomation } from '../automations/store'
import type { Bot, RemovedBot } from '../automations/types'
import { dataDirReady } from '../data-dir'
import type { HandoffBridge } from '../missions/handoff'
import { botHome, whenOf } from './bots-core'
import { botFolders, installGitGuard, isRepoOf, recordBotWork } from './git-guard'
import {
  holdToStart,
  homeAnswers,
  isBadHome,
  lookAt,
  nameOf,
  nearestReal,
  openWay,
  readBotContext,
  readBotHome
} from './files'
import {
  ARGUMENT_LIMIT,
  buildGate,
  closedPlaces,
  gateInFile,
  gateProblems,
  hasShell,
  NOTES,
  recordBase,
  settingsText,
  tooManyPlaces,
  withGate,
  type BotColumn,
  type Gate
} from './gate-core'
import {
  ABSENT,
  HOMES_LIMIT,
  homesOnDisk,
  knownFolders,
  privateFiles,
  TooManyFiles,
  TooManyHomes,
  Unlisted
} from './private-files'
import { inOneOf, leadsTo, networkFacts, sandboxPlaces } from './network'
import { CLAUDE_HEADLESS_FLAG } from '../claude-headless'
import { statusLineInbox } from '../statusline'
import { checkCurl, checkSandbox, type SandboxCheck } from './sandbox-probe'

// ---- Why a session does not start ------------------------------------------------------------

export type BotRefusalKey =
  | 'badHome'
  | 'homeGone'
  | 'homeFailed'
  | 'linkedFolder'
  | 'linkedChoice'
  | 'storeUnread'
  | 'gateLost'
  | 'gone'
  | 'noResume'
  | 'recordLost'
  | 'noSandbox'
  | 'tooManyHomes'
  | 'tooManyFiles'
  | 'tooBig'
  | 'tooLong'
  | 'startFailed'

/** `key` is a key of `automations.bot.*`, `params` what fills it. */
export interface BotRefusal {
  ok: false
  key: BotRefusalKey
  params: Record<string, string>
  /** `noSandbox` only: what the check said. */
  sandbox?: Extract<SandboxCheck, { ok: false }>
}

const refuse = (key: BotRefusalKey, params: Record<string, string> = {}): BotRefusal => ({
  ok: false,
  key,
  params
})

/** The English of {@link BotRefusalKey}, for the terminal and the control server; the deck has the same. */
const ENGLISH: Record<BotRefusalKey, string> = {
  badHome: '{path} is a link to another place, so {bot} does not run.',
  homeGone: '{path} is missing, so {bot} does not run. Save its instructions to create it again.',
  homeFailed: 'Harnu cannot read or create {path}, so {bot} does not run.',
  linkedFolder:
    '{path} is not the folder you chose any more: it leads to {real} now. So {bot} does not run. Put the folder back, or choose it again in the form.',
  linkedChoice:
    '{path} goes through the link {link}. A bot can have made it, or it leads to a folder with your SSH keys. Choose a folder with no link on the way.',
  storeUnread: 'Harnu could not read its automations, so bots do not start.',
  gateLost:
    '{bot} did not start, because the protection of its rules was not in place. Restart Harnu, and report it if it happens again.',
  gone: 'Its bot was removed, so it does not run.',
  noResume:
    'Sessions here cannot be resumed: a session record of {bot} cannot be read or is gone, so Harnu cannot tell which are its own. Start a new one.',
  recordLost:
    "This session was {bot}'s, and Harnu's record of it cannot be read or is gone, so it cannot open with the bot's rules protected. Start a new one.",
  noSandbox:
    '{routine} is paused: this computer cannot protect the rules of {bot} while it runs commands',
  tooManyHomes:
    "{path} has too many folders that are no bot's, so {bot} does not run. Delete the ones you do not need.",
  tooManyFiles:
    '{path} has more than 10,000 files directly in it, and the link {link} leads there, so {bot} does not run. Remove the link, or delete files there.',
  tooBig:
    '{bot} does not run: Harnu must close {count} places to it, more than Claude Code takes. Delete worktrees and bot folders you do not need.',
  tooLong:
    '{bot} did not start: its instructions, its memory or the prompt is longer than this computer takes. Make them shorter.',
  startFailed:
    '{bot} did not start: this computer did not let Claude Code start ({reason}). Close what you do not need, or restart Harnu, and try again.'
}
export const BOT_REFUSAL_ENGLISH: Readonly<Record<BotRefusalKey, string>> = ENGLISH

const fill = (text: string, params: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '')

/** What is said when there is no sandbox: of a Talk, and the second line, by what the check said (contracts §4). */
const SANDBOX_ENGLISH = {
  talkReadOnly:
    '{bot} is read only here, because this computer cannot protect its rules while it runs commands.',
  noSandboxLinux: 'Install what is missing: {command}',
  cannotStart:
    'bubblewrap is installed, but this system does not let the sandbox start. On Ubuntu, see "Bots on Ubuntu" in the Harnu user guide.'
} as const
export const BOT_SANDBOX_ENGLISH: Readonly<Record<keyof typeof SANDBOX_ENGLISH, string>> =
  SANDBOX_ENGLISH

/** A sentence for the operator: a key of `automations.bot.*` and what fills it. */
export interface BotLine {
  key: string
  params: Record<string, string>
}

/** What to do about a missing sandbox; undefined off Linux. */
export function sandboxLine(
  why: Extract<SandboxCheck, { ok: false }>['why'],
  command?: string
): (BotLine & { key: 'noSandboxLinux' | 'cannotStart' }) | undefined {
  if (why === 'cannot-start') return { key: 'cannotStart', params: {} }
  if (why !== 'missing' || process.platform !== 'linux') return undefined
  return { key: 'noSandboxLinux', params: { command: command ?? 'bubblewrap, socat' } }
}

/** {@link sandboxLine} in English. */
export function sandboxText(line: ReturnType<typeof sandboxLine>): string | undefined {
  return line && fill(SANDBOX_ENGLISH[line.key], line.params)
}

const withSandbox = (text: string, sandbox: BotRefusal['sandbox']): string => {
  const more = sandbox && sandboxText(sandboxLine(sandbox.why, sandbox.command))
  return [text, ...(more ? [more] : [])].join('\n')
}

/** What the operator, or the calling session, reads. */
export const refusalText = (r: BotRefusal): string =>
  withSandbox(fill(ENGLISH[r.key], r.params), r.sandbox)

/** What the window says of a Talk that is read only for want of a sandbox: keys of `automations.bot.*`. */
export interface TalkNotice {
  notice: 'talkReadOnly'
  params: Record<string, string>
  /** What to install, on Linux. */
  more?: BotLine
}
export function talkNotice(r: BotReady): TalkNotice | undefined {
  if (r.column !== 'talk-no-sandbox') return undefined
  const more = r.sandbox && sandboxLine(r.sandbox.why, r.sandbox.command)
  return { notice: 'talkReadOnly', params: { bot: r.bot.name }, ...(more ? { more } : {}) }
}

/** The first line of a Talk that is read only for want of a sandbox, or undefined. */
export const talkReadOnlyText = (r: BotReady): string | undefined =>
  r.column === 'talk-no-sandbox'
    ? withSandbox(fill(SANDBOX_ENGLISH.talkReadOnly, { bot: r.bot.name }), r.sandbox)
    : undefined

const CODES: Record<BotRefusalKey, string> = {
  badHome: 'BOT_HOME_IS_LINK',
  homeGone: 'BOT_HOME_GONE',
  homeFailed: 'BOT_HOME_FAILED',
  linkedFolder: 'BOT_FOLDER_LINKED',
  linkedChoice: 'BOT_FOLDER_LINKED',
  storeUnread: 'BOT_STORE_UNREAD',
  gateLost: 'BOT_GATE_LOST',
  gone: 'BOT_GONE',
  noResume: 'BOT_RECORD_UNREAD',
  recordLost: 'BOT_RECORD_LOST',
  noSandbox: 'NO_SANDBOX',
  tooManyHomes: 'BOT_HOMES_TOO_MANY',
  tooManyFiles: 'BOT_LINKED_FOLDER_TOO_FULL',
  tooBig: 'BOT_RULES_TOO_BIG',
  tooLong: 'BOT_START_TOO_LONG',
  startFailed: 'BOT_START_FAILED'
}

/** The same for a calling session: `CODE: text`. */
export const refusalError = (r: BotRefusal): string => `${CODES[r.key]}: ${refusalText(r)}`

const TOO_BUSY = 'it has too little memory, or too many programs open'
const NO_REASON =
  'the system gave no reason, but most often it has too little memory or too many programs open, or what it was given is too long'
const NOT_ALLOWED = 'it may not run the program'
const WHY: Record<string, string> = {
  E2BIG: 'what it was given is too long',
  EAGAIN: TOO_BUSY,
  EMFILE: TOO_BUSY,
  ENFILE: TOO_BUSY,
  ENOMEM: TOO_BUSY,
  ENOENT: 'the program or its folder is not there',
  EACCES: NOT_ALLOWED,
  EPERM: NOT_ALLOWED
}

/** What the C library of Linux says for the same errors, as the terminal shows it. */
const SAID: Record<string, string> = {
  'Argument list too long': 'E2BIG',
  'Resource temporarily unavailable': 'EAGAIN',
  'Too many open files': 'EMFILE',
  'Too many open files in system': 'ENFILE',
  'Cannot allocate memory': 'ENOMEM',
  'No such file or directory': 'ENOENT',
  'Permission denied': 'EACCES',
  'Operation not permitted': 'EPERM'
}

/** Why the system did not start a process, in plain words where the error is a known one. */
export function whyNotStarted(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  // The terminal library's own words, on macOS and on Linux. It does not keep the system's reason.
  if (/^(posix_spawnp|forkpty\(3\)|openpty\(3\)) failed\.?$/.test(text)) return NO_REASON
  const code = errorCode(e) ?? /\bE[A-Z0-9]{3,}\b/.exec(text)?.[0] ?? ''
  return WHY[code] ?? text.trim().replace(/\.$/, '')
}

/** The process of a session that was ready did not start: the system refused, or {@link enterFolder} did. */
export const startFailed = (ready: BotReady, e: unknown): BotRefusal =>
  e instanceof NotChosen
    ? notChosen(ready.bot, e)
    : refuse('startFailed', { bot: ready.bot.name, reason: whyNotStarted(e) })

/**
 * The program of a session that is ready: the one `find` names, when it is there and may run. Else why not. A
 * terminal of macOS says neither: it ends at once.
 */
export async function programFor(
  ready: BotReady,
  find: () => Promise<string | null>
): Promise<string | BotRefusal> {
  try {
    const program = await find()
    if (!program || !(await fs.stat(program)).isFile())
      throw Object.assign(new Error('no program'), { code: 'ENOENT' })
    await fs.access(program, constants.X_OK)
    return program
  } catch (e) {
    console.warn('[bots] Claude Code cannot run', errorCode(e) ?? e)
    return startFailed(ready, e)
  }
}

/** What `env` says when it cannot run the program. A newer one adds a line of advice when the program is not there. */
const ENV_FAILED = /^env: [^\r\n]+: ([^\r\n:]+)\r?\n(?:env: use -\[v\]S [^\r\n]*\r?\n)?$/

/**
 * The command line of a terminal, so that its shells see the real folder in `PWD`. The terminal library puts the name
 * there that {@link enterFolder} gave, and shells trust it. `env` becomes the program, so the process stays the same.
 * It takes a program with a `=` in its path for one more variable: that one starts as it is.
 */
export const withRealFolder = (
  ready: BotReady,
  program: string,
  args: readonly string[]
): [string, string[]] =>
  program.includes('=')
    ? [program, [...args]]
    : ['/usr/bin/env', [`PWD=${ready.workFolder}`, program, ...args]]

/**
 * Why a session that ended at once never ran its program, or undefined. On Linux the terminal library then
 * leaves with code 1 and one line of its own, and `env` with 126 or 127 on both systems. Only that line and nothing else counts: a session of Claude
 * Code may say anything.
 */
export function programNotRun(
  ready: BotReady,
  exitCode: number,
  said: string
): BotRefusal | undefined {
  const line =
    exitCode === 1 ? /^(?:execvp\(3\)|chdir\(2\)) failed\.: ([^\r\n]+)\r?\n$/ : ENV_FAILED
  const [, why] = line.exec(said) ?? []
  if (why === undefined || ![1, 126, 127].includes(exitCode)) return undefined
  return startFailed(ready, Object.assign(new Error(why), { code: SAID[why] }))
}

// ---- What the rest of the app gives this module ----------------------------------------------

export interface BotStore {
  bots: Bot[]
  removedBots: RemovedBot[]
  automations: StoredAutomation[]
  readOnly?: string
}
let readStore: (() => Promise<BotStore>) | null = null
/** Set by the scheduler, which owns the store. Without it the store counts as unreadable. */
export function setBotStore(fn: (() => Promise<BotStore>) | null): void {
  readStore = fn
}
let writeMcpConfig: ((scope: Scope) => Promise<string | undefined>) | null = null
/** Set by the control server. Without it a bot's session has no Harnu verbs. */
export function setBotMcpConfigWriter(
  fn: ((scope: Scope) => Promise<string | undefined>) | null
): void {
  writeMcpConfig = fn
}

async function storeNow(): Promise<BotStore | null> {
  try {
    const s = readStore && (await readStore())
    return s && !s.readOnly ? s : null
  } catch {
    return null
  }
}

const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code
const recordsRoot = (): string => path.join(app.getPath('userData'), 'bot-sessions')

// ---- Paths and repositories ------------------------------------------------------------------

/** `p`, or the nearest folder above it that is there. */
async function nearestFolder(p: string): Promise<string> {
  const there = await fs.stat(p).then(
    (s) => s.isDirectory(),
    () => false
  )
  return there || path.dirname(p) === p ? p : nearestFolder(path.dirname(p))
}

const within = (root: string, p: string): boolean =>
  p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep)

/** The way to `path` does not lead to the folder the operator chose, but to `real`. */
class NotChosen extends Error {
  constructor(
    readonly path: string,
    readonly real: string
  ) {
    super(`${path} leads to ${real}, which nobody chose`)
  }
}
const notChosen = (bot: Pick<Bot, 'name'>, { path: at, real }: NotChosen): BotRefusal =>
  refuse('linkedFolder', { bot: bot.name, path: at, real })

/** A folder the operator chose, by its name, and the real path it led to then. None: from before Harnu kept it. */
interface Chosen {
  name: string
  real?: string
}

/**
 * What the operator chose for `bot`: its project, or the folder of the general homes, and the projects of its
 * routines; with `routine`, only that one's.
 */
function chosenFor(store: Pick<BotStore, 'automations'>, bot: Bot, routine?: string): Chosen[] {
  const up = (p: string): string => (bot.home === 'repo' ? p : path.dirname(p))
  const own = { name: up(bot.folder), ...(isPath(bot.real) ? { real: up(bot.real) } : {}) }
  const projects = store.automations
    .filter((a) => a.ownerBot === bot.id && (routine === undefined || a.id === routine))
    .flatMap((a) =>
      a.folders
        .filter((f) => f !== bot.folder)
        .map((f) => ({ name: path.resolve(f), real: a.realFolders?.[f] }))
    )
  return [own, ...projects]
}

/**
 * The links on the way to `named`, each looked at once, and where the way ends; null after too many of them. A
 * step that cannot be looked at counts as a folder, and `error` says why: the links before it and after it count.
 */
async function linksTo(
  named: string
): Promise<{ links: string[]; end: string | null; error?: unknown }> {
  const links: string[] = []
  let error: unknown
  const end = await leadsTo(
    named,
    (step, isLink) => (isLink && links.push(step), false),
    (step) =>
      lookAt(step).catch((e) => {
        error ??= e
        return { isSymbolicLink: () => false }
      })
  )
  return { links, end, ...(error !== undefined ? { error } : {}) }
}

/** Whether the folder with the operator's SSH keys is `real`, or in it: by its name, and by where that leads. */
async function holdsKeys(real: string): Promise<boolean> {
  const keys = path.join(homedir(), '.ssh')
  const named = path.join(await nameOf(homedir()), '.ssh')
  return within(real, named) || within(real, await nameOf(keys))
}

/**
 * `full` by its real name, when it is reached through a folder above one of `chosen`: who chose `~/Dev/app` chose the
 * link `~/Dev` too, as long as it leads there still. Else `full`.
 */
async function besideChosen(full: string, chosen: readonly Chosen[]): Promise<string> {
  for (const c of chosen) {
    let [name, real] = [c.name, isPath(c.real) ? c.real : '']
    while (name !== real && real !== '' && path.basename(name) === path.basename(real)) {
      ;[name, real] = [path.dirname(name), path.dirname(real)]
      if (within(name, full) && (await nameOf(name)) === real)
        return path.join(real, path.relative(name, full))
    }
  }
  return full
}

/**
 * The real path of `named`, when it is still what the operator chose. The nearest of `chosen` that it is or lies in
 * must lead where it led when they chose it, and below that no link may be on the way: not even one of theirs, since
 * nobody can tell whose a link is. With nothing chosen, or no real path kept, there may be no link on the way at all.
 * Else it throws {@link NotChosen}.
 */
async function wayTo(named: string, chosen: readonly Chosen[]): Promise<string> {
  const full = path.resolve(named)
  const over = chosen.filter((c) => within(c.name, full))
  const name = over.reduce((a, c) => (c.name.length > a.length ? c.name : a), '')
  const reals = over.flatMap((c) => (c.name === name && isPath(c.real) ? [c.real] : []))
  let start = full
  if (name !== '') {
    const way = await linksTo(name)
    const end = way.end ?? way.links[0]
    const now = await fs.realpath(end).catch(() => end)
    // Where a step cannot be looked at, `now` is no more than a spelling.
    const is = (r: string): boolean =>
      r === now || (way.error !== undefined && inOneOf([r], now) && inOneOf([now], r))
    const linked = way.links.length > 0
    const same = reals.length > 0 ? reals.some(is) : !linked
    if (!same || (linked && (await holdsKeys(now)))) throw new NotChosen(name, now)
    start = path.join(now, path.relative(name, full))
  } else start = await besideChosen(full, chosen)
  const { links, error } = await linksTo(start)
  if (links.length > 0) throw new NotChosen(named, await nameOf(start))
  if (error !== undefined) throw error
  const real = await fs.realpath(start)
  // Not another spelling of the same folder: it was swapped just now.
  if (!inOneOf([start], real) || !inOneOf([real], start)) throw new NotChosen(named, real)
  return real
}

/**
 * Where a bot can have made a link. Its commands write in the folder its session started in, in its notes, in the
 * sandbox's temporary folders and in npm's logs only. Both `bot-folders` and the records name the first two before a session starts, and
 * for good. The store is for a project that was renamed since: its bots are there with the new path.
 */
async function botPlaces(store: Pick<BotStore, 'bots' | 'automations'>): Promise<string[]> {
  installGitGuard(await nearestReal(app.getPath('userData')))
  const named: Chosen[] = [
    ...store.bots.map((b) => ({ name: b.folder, real: b.real })),
    ...store.automations.flatMap((a) =>
      a.ownerBot === undefined
        ? []
        : a.folders.map((name) => ({ name, real: a.realFolders?.[name] }))
    )
  ]
  const there = named.map((c) => (isPath(c.real) ? c.real : wayTo(c.name, []).catch(() => null)))
  return [
    ...new Set([
      ...(await sandboxPlaces()),
      ...(await botFolders()),
      ...[...seen.values()].flatMap((r) => placesIn(r)),
      ...(await Promise.all(there)).filter((p) => p !== null)
    ])
  ]
}

/** The first link on the way to `p` that lies where a bot can write, or null. */
export async function botLinkOn(p: string): Promise<string | null> {
  const places = await botPlaces((await storeNow()) ?? { bots: [], automations: [] })
  return (await linksTo(p)).links.find((l) => inOneOf(places, path.dirname(l))) ?? null
}

/**
 * The first link on the way to `real`, which was a real path once, so the link came later; or null. Null as well where
 * no bot has ever worked: then none made it.
 */
export async function newLinkOn(real: string): Promise<string | null> {
  installGitGuard(await nearestReal(app.getPath('userData')))
  if ((await botFolders()).length === 0 && seen.size === 0) return null
  return (await linksTo(real)).links[0] ?? null
}

/** Where a folder leads that the operator chooses now. */
export interface Place {
  /** None: it is not there, or has no real path, and no link is on the way. */
  real?: string
  /** A link is on the way, so the operator has to see `real` before it is kept. */
  linked: boolean
}

/**
 * Where `folder` leads, which the operator chooses for `bot` now, or why it is no choice of theirs: a link on the way
 * that a bot can have made, or one that leads to the operator's SSH keys. One look at the way decides. In a second one
 * a link could be a folder again, so where the first ended must be its own real path.
 */
export async function chooseFolder(
  bot: Pick<Bot, 'name'>,
  folder: string
): Promise<Place | BotRefusal> {
  const places = await botPlaces((await storeNow()) ?? { bots: [], automations: [] })
  const named = path.resolve(folder)
  const { links, end } = await linksTo(named)
  const linked = links.length > 0
  const now = end === null ? undefined : await fs.realpath(end).catch(() => undefined)
  // Not there yet: where it will be. A folder that has no real path (`/.vol`) has none to show.
  const gone = end !== null && now === undefined && (await lookAt(end).catch(() => null)) === null
  const real = now ?? (gone ? await nameOf(end) : undefined)
  const swapped = real !== undefined && (!inOneOf([end!], real) || !inOneOf([real], end!))
  const link =
    links.find((l) => inOneOf(places, path.dirname(l))) ??
    (real === undefined || (linked && (await holdsKeys(real))) ? links[0] : undefined) ??
    (swapped ? named : undefined)
  if (link !== undefined) return refuse('linkedChoice', { bot: bot.name, path: folder, link })
  return { linked, ...(linked || !gone ? { real } : {}) }
}

/** `at` is no link now, and the form had shown where one led: something changes it. */
export const choiceChanged = (bot: Pick<Bot, 'name'>, at: string): BotRefusal =>
  refuse('linkedChoice', { bot: bot.name, path: at, link: at })

/** The same for the folder of `bot` itself: from there to its notes no link may be on the way either. */
export async function choosePlace(bot: Bot): Promise<Place | BotRefusal> {
  const place = await chooseFolder(bot, bot.folder)
  if ('ok' in place || place.real === undefined || bot.home === 'general') return place
  const at = path.dirname(botHome({ ...bot, folder: place.real }))
  const [link] = (await linksTo(at)).links
  return link === undefined ? place : refuse('linkedChoice', { bot: bot.name, path: at, link })
}

/** The projects of the routine `a` that lead elsewhere than when the operator chose them, and where to. */
export async function movedFolders(
  store: Pick<BotStore, 'bots' | 'automations'>,
  a: StoredAutomation
): Promise<Record<string, string>> {
  const bot = store.bots.find((b) => b.id === a.ownerBot)
  if (!bot || bot.home === 'repo') return {}
  const chosen = chosenFor(store, bot, a.id)
  const all = await Promise.all(
    a.folders.map((f) =>
      wayTo(f, chosen).then(
        () => [],
        (e) => (e instanceof NotChosen ? [[f, e.real] as const] : [])
      )
    )
  )
  return Object.fromEntries(all.flat())
}

/**
 * Why `bot` does not start in `folder`, or with its home where it is: the way there leads elsewhere now. Null also
 * when that cannot be told now: a start looks again and says so.
 */
export async function linkOnWay(
  store: BotStore,
  bot: Bot,
  folder?: string,
  routine?: string
): Promise<BotRefusal | null> {
  const chosen = chosenFor(store, bot, routine)
  // `readBotHome` looks at the home itself.
  for (const p of [path.dirname(botHome(bot)), ...(folder !== undefined ? [folder] : [])]) {
    const no = await wayTo(p, chosen).then(
      () => null,
      (e) => (e instanceof NotChosen ? notChosen(bot, e) : null)
    )
    if (no) return no
  }
  return null
}

export interface RepoFacts {
  mainCheckout?: string
  /** Every linked worktree, real paths. */
  worktrees: string[]
  /** The common git directory. */
  gitDir?: string
}

/** Whether the `.git` of `at` leads into `gitDir`: git lists what a file there names, and a bot can write one. */
async function isWorktreeOf(gitDir: string, at: string): Promise<boolean> {
  const text = await readPlain(path.join(at, '.git'), NOT_A_LINK)
  const named = /^gitdir: (.+?)\r?\n?$/.exec(text)?.[1]
  return (
    !!named &&
    path.dirname(await nearestReal(path.resolve(at, named))) === path.join(gitDir, 'worktrees')
  )
}

/** The worktrees of `repo` that are worktrees of it. */
async function realWorktrees(repo: RepoFacts): Promise<string[]> {
  const { gitDir, worktrees } = repo
  if (!gitDir) return []
  const are = await Promise.all(worktrees.map((w) => isWorktreeOf(gitDir, w).catch(() => false)))
  return worktrees.filter((_w, i) => are[i])
}

/**
 * What of `repo` counts as a place where a bot of `folder` works: nothing when the repository is not that folder's
 * ({@link isRepoOf}). The main checkout is where the git folder is: git was asked for it a moment after.
 */
async function worksIn(repo: RepoFacts, folder: string): Promise<RepoFacts> {
  const { gitDir } = repo
  if (!gitDir || !(await isRepoOf(folder, gitDir).catch(() => false))) return { worktrees: [] }
  const mainCheckout = path.basename(gitDir) === '.git' ? path.dirname(gitDir) : gitDir
  return { gitDir, mainCheckout, worktrees: await realWorktrees(repo) }
}

const GIT_TIMEOUT_MS = 10_000

/** The repository `folder` (a real path) is in. Throws when git cannot say: that is not "no repository". */
export async function repoFacts(folder: string): Promise<RepoFacts> {
  const git = (args: string[]): Promise<string> =>
    runFile('git', ['-C', folder, ...args], {
      timeout: GIT_TIMEOUT_MS,
      env: { ...process.env, LC_ALL: 'C' }
    }).then((r) => r.stdout)
  let common: string
  try {
    common = (await git(['rev-parse', '--git-common-dir'])).replace(/\r?\n$/, '')
  } catch (e) {
    const said = String((e as { stderr?: unknown }).stderr ?? '')
    if (/not a git repository/.test(said)) return { worktrees: [] }
    throw e
  }
  const listed = (await git(['worktree', 'list', '--porcelain']))
    .split('\n')
    .flatMap((l) => (l.startsWith('worktree ') ? [l.slice('worktree '.length)] : []))
  return {
    ...(listed[0] ? { mainCheckout: await nearestReal(listed[0]) } : {}),
    // Only closed to a bot, and one that cannot be looked at is that by its name.
    worktrees: await Promise.all(listed.slice(1).map(nameOf)),
    gitDir: await nearestReal(path.resolve(folder, common))
  }
}

/**
 * Whether a path is in `folder`, in its repository, or in a worktree of it; with `top`, whether it is one of
 * those itself. For the control server.
 */
export async function repoTest(
  folder: string
): Promise<(p: string, top?: boolean) => Promise<boolean>> {
  const real = await nearestReal(folder)
  // The real path of where a bot's session started. When it leads elsewhere now, a bot swapped it for a link.
  if (real !== folder) return async () => false
  const mine = await worksIn(await repoFacts(real), real)
  const roots = [real, ...(mine.mainCheckout ? [mine.mainCheckout] : []), ...mine.worktrees]
  return async (p, top) => {
    const at = await nearestReal(p).catch(() => null)
    return at !== null && roots.some((r) => (top ? r === at : within(r, at)))
  }
}

/**
 * Both the name and the real place of another bot's home, so a home that became a link is covered twice, but
 * not where the link leads to a folder with one of `own` in it. It never fails: a bot can take away the right
 * to look at its home, or a folder above it, and that may stop nobody else.
 */
async function placesOf(home: string, own: readonly string[]): Promise<string[]> {
  const named = path.join(await nameOf(path.dirname(home)), path.basename(home))
  const real = await nameOf(home)
  return real === named || own.some((p) => within(real, p)) ? [named] : [named, real]
}

// ---- The records -----------------------------------------------------------------------------

export interface SessionRecord {
  recordId: string
  /** Real path of the bot's home. */
  home: string
  /** Real path of the folder it works in, and the bot's name then. An earlier build wrote neither. */
  folder?: string
  name?: string
  kind: 'routine' | 'talk' | 'child'
  /** The record of the session it was started or forked from. */
  parent?: string
}

export interface OwnedSession {
  botId: string
  record: SessionRecord
}

/** A bot with records that cannot be read, or are gone. */
interface BrokenBot {
  botId: string
  /** The homes and the work folders its records name. */
  places: string[]
  /** Whether each of those records says where its session worked. */
  sure: boolean
  name?: string
}

interface Records {
  owner?: OwnedSession
  /** The bot whose session it was, when a record seen earlier, or one that is damaged, names it. */
  was?: { botId: string; name?: string }
  /** Bots, each once, with a record that was seen earlier and is gone, or names fewer sessions than it did. */
  lost: BrokenBot[]
  /** `null`: the folder of records itself cannot be read, so nothing is known. */
  broken: BrokenBot[] | null
}

const KINDS: readonly string[] = ['routine', 'talk', 'child']

const isPath = (p: unknown): p is string => typeof p === 'string' && path.isAbsolute(p)

function parseRecord(text: string, recordId: string): SessionRecord | null {
  try {
    const raw = JSON.parse(text) as Partial<SessionRecord> | null
    if (!raw || raw.recordId !== recordId || !isPath(raw.home)) return null
    if (raw.folder !== undefined && !isPath(raw.folder)) return null
    if (typeof raw.kind !== 'string' || !KINDS.includes(raw.kind)) return null
    return {
      recordId,
      home: raw.home,
      ...(raw.folder !== undefined ? { folder: raw.folder } : {}),
      ...(typeof raw.name === 'string' && raw.name.trim() !== '' ? { name: raw.name } : {}),
      kind: raw.kind,
      ...(typeof raw.parent === 'string' ? { parent: raw.parent } : {})
    }
  } catch {
    return null
  }
}

const SESSION_ID = /^[0-9a-f-]{36}$/

/**
 * The ids of a `.starts` file, or null when it is not whole: a line that is cut or says something else, or
 * no id at all, since Harnu writes one before the start. Two hooks at once can share a line.
 */
function parseStarts(text: string): string[] | null {
  const ids = new Set<string>()
  try {
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      for (const start of JSON.parse(`[${line.replace(/\}\s*\{/g, '},{')}]`)) {
        const id = String(start?.session_id).toLowerCase()
        if (!SESSION_ID.test(id)) return null
        ids.add(id)
      }
    }
  } catch {
    return null
  }
  return ids.size > 0 ? [...ids] : null
}

/** What a file said when it was last read. It is read again when its size or time changes. */
const cache = new Map<string, { stamp: string; value: unknown }>()

/** Throws when it cannot be read; `parse` answers null for a file that makes no sense. */
async function readCached<T>(file: string, parse: (text: string) => T): Promise<T> {
  const s = await fs.stat(file, { bigint: true })
  const stamp = `${s.ino}:${s.size}:${s.mtimeNs}`
  const had = cache.get(file)
  if (had?.stamp === stamp) return had.value as T
  const value = parse(await fs.readFile(file, 'utf8'))
  cache.set(file, { stamp, value })
  return value
}

type Said = Pick<SessionRecord, 'folder' | 'name'> & { home?: string }

interface SeenRecord extends Said {
  botId: string
  ids: readonly string[]
}

/**
 * Every record seen since Harnu started, by its path, so one that is deleted or cut short is missed; one
 * that could not be read too, with no ids, and a bot's folder that had no record. Nothing is dropped. It
 * holds each session of a bot once, which is what the files hold.
 */
const seen = new Map<string, SeenRecord>()
/** Records whose start failed and took them away: a look that read one in between does not remember it. */
const undone = new Set<string>()
/** The records being written now, and all since Harnu started. */
let writing = 0
let begun = 0

function see(base: string, botId: string, ids: readonly string[], said?: Said): void {
  if (undone.has(base)) return
  const had = seen.get(base)
  const known = new Set(had?.ids)
  const added = ids.filter((i) => !known.has(i))
  seen.set(base, {
    botId,
    home: said?.home ?? had?.home,
    folder: said?.folder ?? had?.folder,
    name: said?.name ?? had?.name,
    ids: had ? (added.length > 0 ? [...had.ids, ...added] : had.ids) : ids
  })
}

const placesIn = (r: Said): string[] => [r.home, r.folder].filter((p) => p !== undefined)

/** Read the records once when Harnu starts, so that what is lost after that is missed. */
export const seeRecords = async (): Promise<void> => void (await readRecords(''))

/** Everything the records say about `sessionId`, read now, and what they no longer say. */
async function readRecords(sessionId: string): Promise<Records> {
  const root = recordsRoot()
  const id = sessionId.toLowerCase()
  // Taken before the look: a record written during it is not one that is gone.
  const before = [...seen]
  const quiet = writing === 0 ? begun : -1
  const now = new Map<string, readonly string[]>()
  const missed = (): Pick<Records, 'was' | 'lost'> => {
    const records = before.filter(([base]) => !undone.has(base))
    const was = records.find(([, r]) => r.ids.includes(id))?.[1]
    const lost = new Map<string, BrokenBot>()
    for (const [base, r] of records) {
      const ids = now.get(base)
      if (ids && (ids === r.ids || r.ids.every((i) => ids.includes(i)))) continue
      const bad = lost.get(r.botId)
      lost.set(r.botId, {
        botId: r.botId,
        places: [...new Set([...(bad?.places ?? []), ...placesIn(r)])],
        sure: bad?.sure !== false && r.folder !== undefined,
        name: r.name ?? bad?.name
      })
    }
    return { ...(was ? { was } : {}), lost: [...lost.values()] }
  }
  let dirs: Dirent[]
  try {
    dirs = await fs.readdir(root, { withFileTypes: true })
  } catch (e) {
    return { broken: errorCode(e) === 'ENOENT' ? [] : null, ...missed() }
  }
  const broken: BrokenBot[] = []
  /** The bot of a damaged record that names it, read in this look for the first time. */
  let damaged: Records['was']
  let owner: (OwnedSession & { at: number }) | undefined
  for (const entry of dirs.filter((d) => !d.name.startsWith('.'))) {
    const botId = entry.name
    const dir = path.join(root, botId)
    const places = new Set<string>()
    let name: string | undefined
    const names = entry.isDirectory() ? await fs.readdir(dir).catch(() => null) : null
    const ids = new Set(
      (names ?? []).flatMap((n) => /^([^.].*)\.(?:json|starts|turns)$/.exec(n)?.[1] ?? [])
    )
    // Harnu makes the folder with its first record in it, so one with none has lost them.
    let whole = ids.size > 0
    let sure = whole
    now.set(dir, [])
    if (whole) seen.delete(dir)
    // Not while Harnu makes one: that folder is empty for a moment.
    else if (writing === 0 && begun === quiet) see(dir, botId, [])
    for (const recordId of ids) {
      const base = path.join(dir, recordId)
      const record = await readCached(`${base}.json`, (t) => parseRecord(t, recordId)).catch(
        () => null
      )
      if (record) for (const p of placesIn(record)) places.add(p)
      name = record?.name ?? name
      const starts = await readCached(`${base}.starts`, parseStarts).catch(() => null)
      now.set(base, starts ?? [])
      see(base, botId, starts ?? [], record ?? undefined)
      if (!record || !starts) {
        whole = false
        // What an earlier look read is not asked: after a restart the answer would be another.
        if (record?.folder === undefined) sure = false
        if (starts?.includes(id)) damaged = seen.get(base)
        continue
      }
      if (!starts.includes(id)) continue
      // Resumed inside a second bot's Talk, it is the bot's that started it last.
      const at = await fs.stat(`${base}.starts`).then(
        (s) => s.mtimeMs,
        () => 0
      )
      if (!owner || at >= owner.at) owner = { botId, record, at }
    }
    if (!whole) {
      name ??= [...seen.values()].find((r) => r.botId === botId && r.name)?.name
      broken.push({ botId, places: [...places], sure, name })
    }
  }
  return {
    ...(owner ? { owner: { botId: owner.botId, record: owner.record } } : {}),
    broken,
    ...(damaged ? { was: damaged } : {}),
    ...missed()
  }
}

/**
 * Where the homes of removed bots are. The store keeps them; the session records are a second source, and
 * so a damaged one matters only when nothing else says where the home of its bot is: then this throws.
 */
async function removedHomes(store: BotStore, own: readonly string[]): Promise<string[]> {
  const { broken } = await readRecords('')
  if (broken === null) throw new Unlisted(recordsRoot())
  const recorded = [...seen.values()].flatMap((r) =>
    r.home ? [{ id: r.botId, home: r.home }] : []
  )
  const told = new Set([...store.bots, ...store.removedBots, ...recorded].map((b) => b.id))
  const unknown = broken.find((b) => !told.has(b.botId))
  if (unknown) throw new Unlisted(path.join(recordsRoot(), unknown.botId))

  const homes = [...new Set([...store.removedBots, ...recorded].map((b) => b.home))]
  const places = await Promise.all(
    homes.map(async (home) => {
      const gone = await fs.lstat(home).then(
        () => false,
        (e) => ABSENT.includes(errorCode(e))
      )
      return gone ? [] : placesOf(home, own)
    })
  )
  return places.flat()
}

/** The bot a session is of, or undefined. For who is asking and who may be messaged, never to start one. */
export async function ownerOf(sessionId: string): Promise<OwnedSession | undefined> {
  return (await readRecords(sessionId)).owner
}

/** What `mayBeOf` asks of git, each folder once. */
type GitDirOf = (folder: string) => Promise<string | undefined>

/** Whether the unreadable or lost records of `bad` may be about the session in `cwd`. */
async function covers(
  bad: BrokenBot,
  cwd: string,
  store: BotStore | null,
  gitDirOf: GitDirOf
): Promise<boolean> {
  const bot = store?.bots.find((b) => b.id === bad.botId)
  // When a record does not say where its session worked, only a repo bot's project still tells: the bot
  // never works outside that repository. Not once the project is gone, or is a link, which may have led to
  // another. A general bot's routine can have moved, and a removed bot is not in the store: any session
  // may be its own.
  if (!bad.sure) {
    const project = bot?.home === 'repo' ? bot.folder : undefined
    if (!project || (await fs.realpath(project).catch(() => null)) !== project) return true
  }
  const places = new Set([
    ...bad.places,
    ...(bot ? [botHome(bot), ...(bot.home === 'repo' ? [bot.folder] : [])] : []),
    ...(store?.automations ?? []).filter((a) => a.ownerBot === bad.botId).flatMap((a) => a.folders)
  ])
  if (places.size === 0) return true
  try {
    const at = await nearestReal(cwd)
    const gitDir = await gitDirOf(at)
    const roots = await Promise.all([...places].map(nearestReal))
    if (roots.some((root) => within(root, at))) return true
    // The same repository, whichever worktree of it.
    return !!gitDir && (await Promise.all(roots.map(gitDirOf))).includes(gitDir)
  } catch {
    return true
  }
}

/** The bot's name now, else the one its record kept. Never an id. */
const nameFor = (store: BotStore | null, bot: { botId: string; name?: string }): string =>
  store?.bots.find((b) => b.id === bot.botId)?.name ?? bot.name ?? 'a bot'

/** The refusal when the unreadable or lost record of one of `bots` may be about the session in `cwd`. */
async function mayBeOf(bots: readonly BrokenBot[], cwd: string): Promise<BotRefusal | null> {
  if (bots.length === 0) return null
  const store = await storeNow()
  const asked = new Map<string, Promise<string | undefined>>()
  const gitDirOf: GitDirOf = async (folder) => {
    const at = await nearestFolder(folder)
    const answer = asked.get(at) ?? repoFacts(at).then((r) => r.gitDir)
    asked.set(at, answer)
    return answer
  }
  for (const bad of bots) {
    if (await covers(bad, cwd, store, gitDirOf))
      return refuse('noResume', { bot: nameFor(store, bad) })
  }
  return null
}

/**
 * Whose session is about to be resumed or forked: a bot's, an ordinary one (`null`), or one that may not
 * be, because a record that could name it cannot be read or is gone.
 */
export async function resumeOwner(
  sessionId: string,
  cwd: string
): Promise<OwnedSession | BotRefusal | null> {
  const { owner, was, broken, lost } = await readRecords(sessionId)
  if (broken === null) return refuse('noResume', { bot: recordsRoot() })
  const unread = await mayBeOf(broken, cwd)
  if (unread) return unread
  if (owner) return owner
  return was ? refuse('recordLost', { bot: nameFor(await storeNow(), was) }) : mayBeOf(lost, cwd)
}

/** Put a file or a folder on the disk, so that a power cut does not take it back. */
async function flush(at: string): Promise<void> {
  const handle = await fs.open(at, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Write a session's record, and the id it is about to have, before it starts. */
async function writeRecord(
  userData: string,
  botId: string,
  record: SessionRecord,
  sessionId: string
): Promise<void> {
  const base = recordBase(userData, botId, record.recordId)
  const dir = path.dirname(base)
  const key = path.join(recordsRoot(), botId, record.recordId)
  writing++
  begun++
  try {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    await fs.writeFile(
      `${base}.starts`,
      `${JSON.stringify({ session_id: sessionId, source: 'harnu' })}\n`,
      { mode: 0o600, flag: 'wx' }
    )
    await flush(`${base}.starts`)
    // A power cut before this one is whole leaves a record that cannot be read, which refuses.
    await atomicWriteFile(`${base}.json`, JSON.stringify(record), 0o600)
    await flush(`${base}.json`)
    await flush(dir)
    await flush(path.dirname(dir))
  } catch (e) {
    undone.add(key)
    seen.delete(key)
    await Promise.all(
      ['.starts', '.json'].map((s) => fs.rm(base + s, { force: true }).catch(() => {}))
    )
    // Goes only when it is empty: a folder without a record counts as one that lost them.
    await fs.rmdir(dir).catch(() => {})
    throw e
  } finally {
    writing--
  }
  see(key, botId, [sessionId.toLowerCase()], record)
}

// ---- Starting one ----------------------------------------------------------------------------

export interface BotStart {
  botId: string
  kind: SessionRecord['kind']
  /** A routine's own choice; a Talk's and a child's column is worked out here. */
  mode?: 'read-only' | 'make-changes'
  /** The folder it works in. */
  folder: string
  /** The id Harnu minted, or the one it resumes. */
  sessionId: string
  webSwitch?: boolean
  /** The Hook Bridge's `--settings` JSON, or null when it is down. */
  hookSettingsJson: string | null
  /** The same for a session without commands on a computer without `curl`. */
  httpHooksJson?: string | null
  /** The routine this is a run of, and its name for the operator. */
  automationId?: string
  routine?: string
  /** A resume keeps its record. */
  resumes?: SessionRecord
  /** The record it was forked or started from. */
  parent?: string
}

export interface BotReady {
  ok: true
  /** The folder it was asked to start in, and the real one its gate is made for. */
  folder: string
  workFolder: string
  column: BotColumn
  gate: Gate
  bot: Bot
  /** The routine this is a run of. */
  routine?: string
  /** What Harnu adds to its system prompt; absent for a child. */
  context?: string
  /** Its own `--mcp-config`, when it has verbs and the control server is up. */
  mcpConfigPath?: string
  /** `talk-no-sandbox` only: what the check said. */
  sandbox?: BotRefusal['sandbox']
  /** Set by {@link enterFolder}, called when the session ends. */
  leave?: () => Promise<void>
}

const CONTEXT_KEYS: Record<string, BotRefusalKey> = {
  BAD_HOME: 'badHome',
  HOME_GONE: 'homeGone',
  HOME_FAILED: 'homeFailed'
}

const localDate = (d = new Date()): string =>
  [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')

function hooksOf(json: string | null): Record<string, unknown> | null {
  if (!json) return null
  const { hooks } = JSON.parse(json) as { hooks?: Record<string, unknown> }
  return hooks ?? null
}

/** Whether the sandbox can start; a check that itself fails says no. */
export const sandboxNow = (): Promise<SandboxCheck> =>
  checkSandbox().catch((): SandboxCheck => ({ ok: false, why: 'missing' }))

/** Since when a bot that runs commands has started without `curl`, and how to install it. */
export interface NoCurl {
  since: number
  command?: string
}
let noCurl: NoCurl | null = null
let curlChanged: () => void = () => {}
/** Told when {@link NoCurl} begins or ends. */
export const onCurlChange = (cb: () => void): void => void (curlChanged = cb)

/** Whether there is `curl`. Without it Harnu hears nothing from a bot that runs commands: only one that `needs` it says so. */
async function hasCurl(needs: boolean): Promise<boolean> {
  const check = await checkCurl().catch(() => ({ ok: true }) as const)
  const had = noCurl
  if (check.ok) noCurl = null
  else if (had || needs)
    noCurl = {
      since: had?.since ?? Date.now(),
      ...(check.command ? { command: check.command } : {})
    }
  if (!had !== !noCurl) curlChanged()
  return check.ok
}

/** What the starts of bots found, looked at again while it was missing. */
export async function missingCurl(): Promise<NoCurl | null> {
  if (noCurl) await hasCurl(false)
  return noCurl
}

/** Whether a session of this column can start with the sandbox as it is. */
const needsSandbox = (column: BotColumn): boolean =>
  hasShell(column) || process.platform === 'win32'

/**
 * Before a start, and only then: open the folders another bot may have closed on the way to this bot's home and
 * to `folder`, where a session of it works. A bot can do that in its own project and in the folders it works in.
 * Nothing is opened, and the refusal comes back, when the way leads elsewhere than the operator chose.
 */
async function openWaysOf(
  store: BotStore,
  bot: Bot,
  folder?: string,
  routine?: string
): Promise<BotRefusal | null> {
  const linked = await linkOnWay(store, bot, folder, routine)
  if (linked) return linked
  const projects = [
    ...store.bots.flatMap((b) => (b.home === 'repo' ? [b.folder] : [])),
    ...store.automations.flatMap((a) => (a.ownerBot !== undefined ? a.folders : []))
  ]
  const shared = path.dirname(botHome(bot))
  await openWay(projects, shared)
  if (folder !== undefined) await openWay(projects, folder, true)
  if (process.platform === 'darwin' && !(await homeAnswers(bot)))
    await openWay(projects, shared, true)
  return null
}

/** The same for a routine, whose folder is looked for before anything else. */
export async function openForRoutine(
  botId: string,
  folder: string,
  routine: string
): Promise<void> {
  const store = await storeNow()
  const bot = store?.bots.find((b) => b.id === botId)
  if (store && bot) await openWaysOf(store, bot, folder, routine)
}

/**
 * Check everything a bot's session needs and build its gate. Nothing has started when it answers; the
 * record is written last, so a refused start leaves none.
 */
export async function prepareBotSession(start: BotStart): Promise<BotReady | BotRefusal> {
  const store = await storeNow()
  if (!store) return refuse('storeUnread')
  const bot = store.bots.find((b) => b.id === start.botId)
  if (!bot) return refuse('gone')
  const no = (key: BotRefusalKey, at = ''): BotRefusal => refuse(key, { bot: bot.name, path: at })

  const linked = await openWaysOf(store, bot, start.folder, start.automationId)
  if (linked) return linked
  const found = await readBotHome(bot)
  if (!found.ok) return no(found.error, found.path)

  let column: BotColumn =
    start.kind === 'child' ? 'child' : start.kind === 'talk' ? 'talk' : (start.mode ?? 'read-only')
  let missing: BotRefusal['sandbox']
  if (needsSandbox(column)) {
    const sandbox = await sandboxNow()
    if (!sandbox.ok) {
      if (column !== 'talk' || sandbox.why === 'windows') {
        return {
          ...refuse('noSandbox', { bot: bot.name, routine: start.routine ?? bot.name }),
          sandbox
        }
      }
      column = 'talk-no-sandbox'
      missing = sandbox
    }
  }

  // Without a sandbox there is no proxy in the way, so Claude Code can send the hooks itself.
  const shell = hasShell(column)
  const byHttp = !(await hasCurl(shell)) && !shell
  const hooks = byHttp ? (start.httpHooksJson ?? null) : start.hookSettingsJson

  // The rules are written for the real path: a rule for a name that is a link matches nothing.
  let at = start.folder
  try {
    const userData = await nearestReal(app.getPath('userData'))
    installGitGuard(userData)
    at = botHome(bot)
    const chosen = chosenFor(store, bot, start.automationId)
    const home = await wayTo(at, chosen)
    at = start.folder
    const workFolder = await wayTo(at, chosen)
    // A repository a bot made for itself is none of Harnu's: its start goes on without one.
    const repo = await repoFacts(workFolder).catch((e): RepoFacts => {
      if (errorCode(e) === 'BOT_CAN_WRITE') return { worktrees: [] }
      throw e
    })
    const mine = await worksIn(repo, workFolder)
    const named = store.bots.filter((b) => b.id !== bot.id).map(botHome)
    const projects = [
      ...(await knownFolders(userData)),
      ...store.bots.flatMap((b) => (b.home === 'repo' ? [b.folder] : [])),
      ...store.automations.flatMap((a) => a.folders),
      ...repo.worktrees,
      ...(repo.mainCheckout ? [repo.mainCheckout] : []),
      workFolder
    ]
    const own = [home, workFolder]
    const known = [
      ...(await Promise.all(named.map((p) => placesOf(p, own)))).flat(),
      ...(await removedHomes(store, own))
    ]
    const otherHomes = [...known, ...(await homesOnDisk(projects, home, known))].filter(
      (p) => !within(p, home)
    )
    // Both ways a session starts give it this environment (`pty.ts`, `scheduler-shell.ts`).
    const { env } = process
    const configDir = env.CLAUDE_CONFIG_DIR && path.resolve(workFolder, env.CLAUDE_CONFIG_DIR)
    const claudeAt = configDir ? { configDir } : {}
    const notes = NOTES.map((n) => path.join(home, n))
    // What is named here stays open, so only what is the session's own: a bot can write a `.git` that names any
    // repository. All of `repo` may be used where it closes more.
    const needs = [...notes, workFolder, mine.mainCheckout, mine.gitDir].filter(
      (p) => p !== undefined
    )
    const bots = [home, ...otherHomes, ...(repo.gitDir ? [repo.gitDir] : [])]
    const real = (all: string[]): Promise<string[]> => Promise.all([...new Set(all)].map(nameOf))
    // The agent stays closed when its socket lies in any folder Harnu knows. A link in `~/.ssh` is followed unless
    // it leads on through a folder where a bot really can write: a wider list would leave the operator's keys open.
    const mayWrite = await real([...bots, ...projects])
    const didWrite = await real([
      ...[home, ...otherHomes, workFolder],
      ...(mine.gitDir ? [mine.gitDir] : []),
      ...(await botFolders())
    ])
    const privatePaths = await privateFiles({ userData, ...claudeAt, needs, mayWrite: didWrite })
    const network = await networkFacts({ env, ...claudeAt, mayWrite })

    let context: string | undefined
    if (column !== 'child') {
      const routines = store.automations
        .filter((a) => a.ownerBot === bot.id)
        .map((a) => ({
          id: a.id,
          name: a.name,
          when: whenOf(a.triggers),
          prompt: a.do.kind === 'prompt' ? a.do.prompt : a.do.goal
        }))
      // Told and read by its real path, which is the one the rules name.
      const there: Bot = { ...bot, home: 'general', folder: home }
      try {
        context = await readBotContext(there, routines, localDate())
      } catch (e) {
        const [code, where] = String((e as Error).message).split(/: (.*)/s)
        return no(CONTEXT_KEYS[code] ?? (isBadHome(e) ? 'badHome' : 'homeFailed'), where ?? home)
      }
    }

    const verbs = botVerbs(column)
    const record: SessionRecord = start.resumes ?? {
      recordId: randomUUID(),
      home,
      folder: workFolder,
      name: bot.name,
      kind: start.kind,
      ...(start.parent ? { parent: start.parent } : {})
    }
    const inline = buildGate({
      column,
      bot,
      home,
      otherHomes: [...new Set(otherHomes)],
      privatePaths,
      workFolder,
      ...(repo.mainCheckout ? { mainCheckout: repo.mainCheckout } : {}),
      otherWorktrees: repo.worktrees.filter((w) => w !== workFolder),
      ...(repo.gitDir ? { gitDir: repo.gitDir } : {}),
      userData,
      webSwitch: start.webSwitch === true,
      verbs,
      recordId: record.recordId,
      hooks: hooksOf(hooks),
      statusInbox: await statusLineInbox(),
      network
    })
    if (tooManyPlaces(inline, process.platform, workFolder)) {
      const count = String(closedPlaces(inline).length)
      return refuse('tooBig', { bot: bot.name, count })
    }
    const gate = gateInFile(inline, path.join(userData, GATES, `${randomUUID()}.json`))

    const scope: BotScope | null =
      column === 'child'
        ? null
        : {
            role: 'bot',
            botId: bot.id,
            column,
            folder: workFolder,
            sessionId: start.sessionId,
            ...(start.automationId ? { automationId: start.automationId } : {})
          }
    const config = scope && (await writeMcpConfig?.(scope))
    const mcpConfigPath = config ? await fs.realpath(config) : undefined

    // Nothing is written in the folder, nor written down, when it was swapped since.
    const last = await wayTo(start.folder, chosen)
    if (last !== workFolder) throw new NotChosen(start.folder, last)
    // Before the folders count as a bot's: after that nothing old is copied.
    for (const root of new Set([mine.mainCheckout ?? workFolder, workFolder]))
      await dataDirReady(root)
    await recordBotWork({ gitDir: repo.gitDir, ...mine, workFolder, home })
    if (!start.resumes) {
      at = recordsRoot()
      await writeRecord(userData, bot.id, record, start.sessionId)
    }
    return {
      ok: true,
      folder: start.folder,
      workFolder,
      column,
      gate,
      bot,
      ...(start.automationId ? { routine: start.automationId } : {}),
      ...(context !== undefined ? { context } : {}),
      ...(mcpConfigPath ? { mcpConfigPath } : {}),
      ...(missing ? { sandbox: missing } : {})
    }
  } catch (e) {
    if (e instanceof NotChosen) return notChosen(bot, e)
    console.warn('[bots] a session could not be prepared', errorCode(e) ?? e)
    if (e instanceof TooManyHomes) return no('tooManyHomes', e.path)
    if (e instanceof TooManyFiles)
      return refuse('tooManyFiles', { bot: bot.name, path: e.path, link: e.link })
    return no('homeFailed', e instanceof Unlisted ? e.path : at)
  }
}

/** In the data folder, which no bot can read or write: the settings of each session, in a file of its own. */
const GATES = 'bot-gates'
/** The ones this Harnu wrote and has not taken away. */
const written = new Set<string>()
const GATE_FILE = /^[0-9a-f-]{36}\.json$/
const DAY_MS = 86_400_000

/** Take away the settings of a session that has ended, or did not start. */
async function dropGate(gate: Gate): Promise<void> {
  if (gate.file === undefined || !written.delete(gate.file)) return
  await fs.rm(gate.file, { force: true }).catch(() => {})
}

/**
 * Look at the folder of a session once more, right before its process starts, and give the name to start it in. A bot
 * can swap the folder at any moment. This name stays the folder that was looked at, so the process starts there and
 * nowhere else; by its path it would follow a swap in between, and its commands could write where the link leads
 * (measured). Once Claude Code runs, a swap opens nothing (ADR-0030). Throws what {@link startFailed} takes.
 */
export async function enterFolder(ready: BotReady): Promise<string> {
  const store = await storeNow()
  if (!store) throw new Error('Harnu could not read its automations')
  const bot = store.bots.find((b) => b.id === ready.bot.id) ?? ready.bot
  const chosen = chosenFor(store, bot, ready.routine)
  await wayTo(botHome(bot), chosen)
  const now = await wayTo(ready.folder, chosen)
  if (now !== ready.workFolder) throw new NotChosen(ready.folder, now)
  try {
    const { name, done } = await holdToStart(ready.workFolder)
    ready.leave = done
    return name
  } catch (e) {
    throw isBadHome(e) ? new NotChosen(ready.folder, await nameOf(ready.folder)) : e
  }
}

/** Take away what a session that has ended still held. */
export async function sessionEnded(ready: BotReady): Promise<void> {
  await dropGate(ready.gate)
  await ready.leave?.().catch(() => {})
  delete ready.leave
}

/** Take away what a session needed to start, when it did not. */
export async function dropStart(ready: BotReady): Promise<void> {
  await sessionEnded(ready)
  if (ready.mcpConfigPath) await fs.rm(ready.mcpConfigPath, { force: true }).catch(() => {})
}

/** Take away what an earlier Harnu left when it was cut off. The sessions of that one ended with it. */
async function sweepGates(dir: string): Promise<void> {
  for (const name of (await fs.readdir(dir)).filter((n) => GATE_FILE.test(n))) {
    const file = path.join(dir, name)
    const s = await fs.lstat(file)
    if (s.isFile() && !written.has(file) && Date.now() - s.mtimeMs > DAY_MS) await fs.rm(file)
  }
}

/** Write the settings file of `gate`, and read it as Claude Code will. */
async function writeGate(gate: Gate, file: string): Promise<string | null> {
  const dir = path.dirname(file)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  void sweepGates(dir).catch(() => {})
  written.add(file)
  await fs.writeFile(file, settingsText(gate), { mode: 0o600, flag: 'wx' })
  return fs.readFile(file, 'utf8').catch(() => null)
}

/**
 * The last step before every start: put the settings where the command line says they are, and read both. A
 * problem means the gate is not what was built, and nothing may start; what was written is taken away. The one
 * place that also notes the start for the probe (contracts §5).
 */
export async function checkFinal(
  argv: readonly string[],
  ready: BotReady,
  folder: string
): Promise<BotRefusal | null> {
  const { gate, bot } = ready
  const no = async (refusal: BotRefusal): Promise<BotRefusal> => {
    await dropStart(ready)
    return refusal
  }
  if (process.platform === 'linux' && argv.some((a) => Buffer.byteLength(a) > ARGUMENT_LIMIT))
    return no(refuse('tooLong', { bot: bot.name }))
  let onDisk: string | null | undefined
  try {
    if (gate.file !== undefined) onDisk = await writeGate(gate, gate.file)
  } catch (e) {
    console.warn('[bots] the settings of a session could not be written', errorCode(e) ?? e)
    return no(refuse('homeFailed', { bot: bot.name, path: path.dirname(gate.file!) }))
  }
  const problems = gateProblems(argv, gate, onDisk)
  if (problems.length > 0) {
    console.error('[bots] not started, the gate was not in place:', problems.join('; '))
    return no(refuse('gateLost', { bot: bot.name }))
  }
  const out = process.env.HARNU_BOT_PROBE_OUT
  if (out) {
    const note = { column: ready.column, folder, argv, settings: settingsText(gate) }
    await fs.appendFile(out, `${JSON.stringify(note)}\n`, { mode: 0o600 })
  }
  return null
}

/** The command line of a Talk or a child in a terminal: how it starts, then only what is named here. */
export function terminalArgv(input: {
  base: readonly string[]
  ready: BotReady
  model?: string
  effort?: string
  /** Real path of the staged skills. */
  pluginDir?: string
  prompt?: string
}): string[] {
  const { base, ready, model, effort, pluginDir, prompt } = input
  return withGate(
    [
      ...base,
      ...(model ? [CLAUDE_HEADLESS_FLAG.model, model] : []),
      ...(effort ? [CLAUDE_HEADLESS_FLAG.effort, effort] : []),
      ...(ready.context ? ['--append-system-prompt', ready.context] : []),
      ...(ready.mcpConfigPath ? ['--mcp-config', ready.mcpConfigPath] : []),
      ...(pluginDir ? ['--plugin-dir', pluginDir] : []),
      ...(prompt ? ['--', prompt] : [])
    ],
    ready.gate
  )
}

// ---- Talk --------------------------------------------------------------------------------------

export interface OpenedTalk {
  ok: true
  /** Where the session opens. */
  folder: string
  /** The id its record waits for. */
  sessionId: string
  ready: BotReady
}

/**
 * Open a Talk with a bot: every check of a start, and the record its session is known by. The window then
 * starts an ordinary new session with that id, and {@link newSessionOwner} finds the record.
 */
export async function openTalk(botId: string): Promise<OpenedTalk | BotRefusal> {
  const store = await storeNow()
  if (!store) return refuse('storeUnread')
  const bot = store.bots.find((b) => b.id === botId)
  if (!bot) return refuse('gone')
  const sessionId = randomUUID()
  // The sidebar names a project by its real path: where it led when the operator chose it.
  const folder = bot.home === 'repo' ? (bot.real ?? bot.folder) : botHome(bot)
  const ready = await prepareBotSession({
    botId,
    kind: 'talk',
    folder,
    sessionId,
    hookSettingsJson: null
  })
  if (!ready.ok) return ready
  return { ok: true, folder, sessionId, ready }
}

/**
 * Whose new session is about to start with an id the window sends: the bot's whose record waits for it, or
 * nobody's (null). A Talk opened here whose record is not found does not start. A record that cannot be
 * read holds back no other new session (contracts §4).
 */
export async function newSessionOwner(
  sessionId: string
): Promise<OwnedSession | BotRefusal | null> {
  const { owner, was } = await readRecords(sessionId)
  if (owner) return owner
  return was ? refuse('gateLost', { bot: nameFor(await storeNow(), was) }) : null
}

// ---- A child on its way ------------------------------------------------------------------------

/** Why no session of `botId` can start now, whatever it may do, or null. */
export async function botRefusal(botId: string): Promise<BotRefusal | null> {
  const store = await storeNow()
  if (!store) return refuse('storeUnread')
  const bot = store.bots.find((b) => b.id === botId)
  if (!bot) return refuse('gone')
  const linked = await linkOnWay(store, bot)
  if (linked) return linked
  const found = await readBotHome(bot)
  return found.ok ? null : refuse(found.error, { bot: bot.name, path: found.path })
}

/** Whether what `r` says of a folder can still be so. The next start says for sure. */
export async function stillHolds(botId: string, r: BotRefusal, routine: string): Promise<boolean> {
  if (r.key === 'tooManyHomes') return stillTooMany(r)
  if (r.key !== 'linkedFolder') return true
  const store = await storeNow()
  const bot = store?.bots.find((b) => b.id === botId)
  return !store || !bot || (await linkOnWay(store, bot, r.params.path, routine)) !== null
}

const stillTooMany = (r: BotRefusal): Promise<boolean> =>
  fs.readdir(r.params.path, { withFileTypes: true }).then(
    (all) => all.filter((e) => e.isDirectory()).length > HOMES_LIMIT,
    (e) => errorCode(e) !== 'ENOENT'
  )

/** Why a bot's child cannot start now, or null. Asked before anything is dispatched. */
export async function childRefusal(botId: string): Promise<BotRefusal | null> {
  const store = await storeNow()
  const bot = store?.bots.find((b) => b.id === botId)
  if (store && bot) {
    const linked = await openWaysOf(store, bot)
    if (linked) return linked
  }
  const no = await botRefusal(botId)
  if (no) return no
  const sandbox = await sandboxNow()
  if (sandbox.ok) return null
  const name = (await storeNow())?.bots.find((b) => b.id === botId)?.name ?? ''
  return { ...refuse('noSandbox', { bot: name, routine: name }), sandbox }
}

/** A bot's child on its way to `pty:create`. */
export interface ChildNote {
  botId: string
  parent?: string
}

/** A start Harnu asked its window for. */
export interface ExpectedStart {
  /** Goes with the request to the window and comes back in `pty:create`. */
  id: string
  /** Nothing is coming. A bot's child that comes after all does not start. */
  drop: () => void
  /** The window named the child's row: from now on the row's id says whose it is too. */
  bind: (sessionKey: string) => void
}

/**
 * Every session Harnu asks its window to start, by the id made for that start: whose child it is, or null
 * for one that is no bot's. Only an id tells them apart. Two starts can share a folder, and the text of a
 * prompt is a bot's to write. Never forgotten, so a second try of a row is what the first one was.
 */
const starts = new Map<string, ChildNote | null>()
/** Ids of starts of a bot's that have not come yet. */
const awaited = new Set<string>()
/** By the id Harnu's window gave the row. */
const bound = new Map<string, ChildNote>()

/** Expect the child of a bot; with no bot, a session that is nobody's. */
export function expectStart(note?: ChildNote): ExpectedStart {
  const id = randomUUID()
  starts.set(id, note ?? null)
  if (note) awaited.add(id)
  return {
    id,
    drop: () => {
      if (!note) return
      starts.delete(id)
      awaited.delete(id)
    },
    bind: (sessionKey) => {
      if (note) bound.set(sessionKey, note)
    }
  }
}

/** `bridge`, for a caller that starts ordinary sessions with the window's `session.dispatchCard`. */
export const ordinaryStarts = (bridge: HandoffBridge): HandoffBridge => ({
  awaitMaterialization: (...a) => bridge.awaitMaterialization(...a),
  dispatch: (command, payload) =>
    bridge.dispatch(
      command,
      command === 'session.dispatchCard'
        ? { ...(payload as object), startId: expectStart().id }
        : payload
    )
})

/** The operator confirmed this start of a bot's card, so it is an ordinary session. */
export function confirmStart(id: string): void {
  if (!starts.has(id)) return
  starts.set(id, null)
  awaited.delete(id)
}

/**
 * Whose session `pty:create` is about to start: a bot's, nobody's (null), or `lost`, for one that names a
 * start Harnu does not know, or an agent's that names none while a bot's child is awaited. A lost one
 * might be that child, so it must not start.
 */
export function takeBotChild(spawn: {
  sessionKey?: string
  startId?: string
  agent: boolean
}): ChildNote | null | 'lost' {
  const mine = spawn.sessionKey === undefined ? undefined : bound.get(spawn.sessionKey)
  if (mine) return mine
  if (spawn.startId === undefined) return spawn.agent && awaited.size > 0 ? 'lost' : null
  const note = starts.get(spawn.startId)
  if (note === undefined) return 'lost'
  awaited.delete(spawn.startId)
  if (note && spawn.sessionKey !== undefined) bound.set(spawn.sessionKey, note)
  return note
}

/** Why a session that is {@link takeBotChild} `lost` does not start. */
export const lostStart = (): BotRefusal => refuse('gateLost', { bot: 'This session' })

/** Whether `sessionId` is a session `botId` started, by its real id or by its row's. */
export async function isBotChild(botId: string, sessionId: string): Promise<boolean> {
  if (bound.get(sessionId)?.botId === botId) return true
  const owner = await ownerOf(sessionId)
  return owner?.botId === botId && owner.record.kind === 'child'
}

/**
 * Whether the session in `cwd` is a bot's, by its id or by its row's, or may be one because a record cannot be
 * read. A worker is not held by a bot's rules, so nothing of such a session goes on to one.
 */
export async function maybeOfBot(sessionId: string, cwd: string): Promise<boolean> {
  if (bound.has(sessionId)) return true
  return (await resumeOwner(spawnedSessionId(sessionId) ?? sessionId, cwd)) !== null
}

export function resetBotSessionsForTests(): void {
  seen.clear()
  undone.clear()
  starts.clear()
  awaited.clear()
  bound.clear()
  cache.clear()
  written.clear()
}
