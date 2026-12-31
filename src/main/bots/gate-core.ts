/**
 * The gate of a bot session (ADR-0030, spec "The gate", contracts §3).
 *
 * A bot may write code and run commands, and must never change its own rules: `bot.md`, its routines
 * (Harnu's data folder), or a file that later runs outside its sandbox. This module is the ONLY place
 * that protection is built, `--settings` and tool flags included, and it is pure: paths in, flags out.
 *
 * It may not read other bots' notes, Claude Code's private files or Harnu's data either.
 *
 * Three layers, each for what the others do not cover:
 *  - path rules (`Edit(...)`, `Read(...)`) hold the file tools;
 *  - the sandbox holds commands, enforced by the operating system whatever a script does;
 *  - {@link gateProblems} reads the final command line, so nothing added later can loosen either.
 */

import * as path from 'node:path'
import { splitOptionArgs } from '../claude-args'
import { SCOPED_MCP_DIR, credentialPaths, type CredentialPath } from '../mcp/credential-files'
import { CLAUDE_HEADLESS_FLAG } from '../claude-headless'
import { SYSTEM_PATH } from '../hook-settings-blob'

/** In the data folder: the skills Harnu stages for bots' sessions, the only part of it a bot may read. */
export const BOT_SKILLS = 'bot-skills'

export type BotColumn = 'read-only' | 'make-changes' | 'talk' | 'talk-no-sandbox' | 'child'

/** What `network.ts` found out for this start. */
export interface NetworkFacts {
  /** The addresses of this computer that are known, as the sandbox compares them. */
  ownAddresses: readonly string[]
  /** Whether those are all of them, in every form. */
  allAddresses: boolean
  /** Real path of the socket of the operator's SSH agent, or null when there is none to open. */
  agentSocket: string | null
  /** The session's traffic goes through another proxy, which looks names up by itself. */
  proxy: boolean
}

export interface GateInput {
  column: BotColumn
  /** The bot of this session. */
  bot: { id: string }
  /** Real path of its home. */
  home: string
  /** Real paths of the homes of every other bot, removed ones too. */
  otherHomes: string[]
  /** Claude Code's private files and Harnu's data folder, as `private-files.ts` lists them at this start. */
  privatePaths: readonly PrivatePath[]
  /** Real path the session starts in. */
  workFolder: string
  /** Absent outside a repository. */
  mainCheckout?: string
  /** Real paths of the linked worktrees at start, without `workFolder`. */
  otherWorktrees: string[]
  /** The common git directory. */
  gitDir?: string
  userData: string
  webSwitch: boolean
  /** Harnu verbs by bare name; `[]` for a child. */
  verbs: readonly string[]
  recordId: string
  /** The Hook Bridge's `hooks` map for a bot's session, each a command; null when it is down. */
  hooks: Record<string, unknown> | null
  /** Where Harnu's status line leaves what it is given; null when the operator has session telemetry off. */
  statusInbox: string | null
  network: NetworkFacts
}

export interface Gate {
  /** The one `--settings` value. */
  settings: Record<string, unknown>
  /** Every flag the gate owns, `--settings` included. */
  flags: string[]
  /** The file that holds `settings`, when `--settings` names one ({@link gateInFile}). */
  file?: string
  /** Where the caller's own `--mcp-config` and `--plugin-dir` may point; null: none is accepted. */
  accepts: { mcpConfigDir: string | null; pluginRoot: string }
  /** What the network of its sandbox is checked against; null for a session that runs no commands. */
  network: NetworkFacts | null
}

type RulePath = CredentialPath

/** `opens`: names in a closed folder that commands may still read, and the file tools may not. */
export type PrivatePath = CredentialPath & { opens?: readonly string[] }

export const NOTES = ['memory', 'journal', 'proposals'] as const
const FILE_TOOLS = ['Edit', 'Write'] as const
const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob', 'Skill', ...FILE_TOOLS] as const
const SHELL_TOOLS = [
  ...READ_ONLY_TOOLS,
  'NotebookEdit',
  'Bash',
  'WebFetch',
  'WebSearch',
  'Agent'
] as const
/** Tools that write files: allowed by path, never by name. */
const WRITES_FILES: readonly string[] = [...FILE_TOOLS, 'NotebookEdit']

/** Whether the column runs commands, and so needs the sandbox to start. */
export function hasShell(column: BotColumn): boolean {
  return column === 'make-changes' || column === 'talk' || column === 'child'
}

/** The closed list for `--tools`. A tool a later Claude Code adds is absent until it is named here. */
export function toolsFor(column: BotColumn, webSwitch: boolean): string[] {
  switch (column) {
    case 'read-only':
      return webSwitch ? [...READ_ONLY_TOOLS, 'WebFetch'] : [...READ_ONLY_TOOLS]
    case 'make-changes':
      return [...SHELL_TOOLS]
    case 'talk':
    case 'child':
      return [...SHELL_TOOLS, 'AskUserQuestion']
    case 'talk-no-sandbox':
      return [...READ_ONLY_TOOLS, 'WebFetch', 'AskUserQuestion']
  }
}

const file = (...parts: string[]): RulePath => ({ path: path.join(...parts), kind: 'file' })
const folder = (...parts: string[]): RulePath => ({ path: path.join(...parts), kind: 'folder' })

/** What Claude Code loads, and may run, from a checkout. `.claude/worktrees/` stays writable. */
function claudeFiles(root: string): RulePath[] {
  return [
    file(root, '.mcp.json'),
    file(root, '.claude', 'settings.json'),
    file(root, '.claude', 'settings.local.json'),
    folder(root, '.claude', 'hooks'),
    folder(root, '.claude', 'skills'),
    folder(root, '.claude', 'agents'),
    folder(root, '.claude', 'commands')
  ]
}

/** The files `worktree-ipc.ts` reads a worktree's setup commands from. */
function worktreeSetupFiles(root: string): RulePath[] {
  return [
    file(root, 'WORKTREE.md'),
    file(root, 'worktree-manifest.md'),
    file(root, 'WORKTREE.local.md'),
    file(root, '.claude', 'worktree.md'),
    file(root, 'bin', 'worktree', 'worktree.config.json')
  ]
}

/** Every folder above `p`, the nearest first. */
function foldersAbove(p: string): string[] {
  const up = path.dirname(p)
  return up === p ? [] : [up, ...foldersAbove(up)]
}

/** Each path once, and none that is in a folder of the list: that one closes it already. */
function once(all: readonly RulePath[]): RulePath[] {
  const folders = new Set(all.filter((p) => p.kind === 'folder').map((p) => p.path))
  const seen = new Set<string>()
  return all.filter(
    (p) =>
      !seen.has(p.path) && seen.add(p.path) && !foldersAbove(p.path).some((up) => folders.has(up))
  )
}

function protectedFromWriting(input: GateInput): RulePath[] {
  const { home, otherHomes, workFolder, mainCheckout, otherWorktrees, gitDir, userData } = input
  const roots = mainCheckout ? [workFolder, mainCheckout] : [workFolder]
  return once([
    input.column === 'child' ? folder(home) : file(home, 'bot.md'),
    ...otherHomes.map((h) => folder(h)),
    folder(userData),
    ...roots.flatMap((r) => [folder(r, '.harnu', 'memory'), folder(r, '.harnu', 'missions-v4')]),
    ...roots.flatMap((r) => [...claudeFiles(r), ...worktreeSetupFiles(r)]),
    ...otherWorktrees.flatMap(claudeFiles),
    ...(gitDir
      ? [
          file(gitDir, 'config'),
          file(gitDir, 'config.worktree'),
          folder(gitDir, 'hooks'),
          // Where `scripts/dev/worktree-install.mjs` keeps the `node_modules` that later worktrees start with.
          folder(gitDir, 'harnu-node-modules')
        ]
      : [])
  ])
}

/** For every column, from a bot's first start. The credential files are named here too, there or not. */
function protectedFromReading(input: GateInput): RulePath[] {
  return once([
    ...input.otherHomes.map((h) => folder(h)),
    ...credentialPaths(input.userData),
    ...input.privatePaths
  ])
}

/**
 * `Edit(//abs/file)` or `Edit(//abs/folder/**)`: the leading `//` is what makes a rule absolute. A rule is a
 * pattern, so the characters that mean something in one are escaped, or a rule for `/a/[x]/bot.md` would
 * never match that file. `\?` and `\\` match nothing at all in Claude Code (measured, 2.1.358), and there
 * the two kinds of rule go opposite ways, each to the side that keeps a bot out.
 */
const pathRule =
  (written: Record<string, string>) =>
  (tool: 'Edit' | 'Read', p: RulePath): string => {
    const literal = p.path.replace(/[\\?*[\]]/g, (c) => written[c] ?? `\\${c}`)
    return `${tool}(/${literal}${p.kind === 'folder' ? '/**' : ''})`
  }

/** A deny rule that matches nothing refuses nothing: `?` is any one character, the real one included. */
const denyRule = pathRule({ '?': '?', '\\': '?' })
/**
 * An allow rule must open that folder and no neighbour: these two are the character itself, in a class that
 * names it many times. The sandbox also opens the folder whose name is the text of the rule, with or without its
 * `\`, and this text is longer than the 255 bytes a name can have.
 */
const only = (code: string): string => `[${code.repeat(86)}]`
const allowRule = pathRule({ '?': only('\\x3f'), '\\': only('\\x5c') })

/** Any one name, in a {@link RulePath}. No path has this character. */
const ANY = '\0'

/**
 * The `Edit` rules for `denyWrite`. Worktrees that lie in one folder share the rules for it, with any name in
 * the place of theirs: seven rules, not seven for each, and a worktree made during the session is closed too.
 * The same files beside them, in a folder that is no worktree, are Claude Code's as well. Only here: the
 * sandbox of Linux takes no pattern for a place that may not be written, so there each keeps its name.
 */
function editRules(denyWrite: readonly RulePath[], worktrees: readonly string[]): string[] {
  const beside = (tree: string): string[] =>
    worktrees.filter((w) => path.dirname(w) === path.dirname(tree))
  const shared = worktrees.filter((w) => beside(w).length > 1)
  const named = new Set(shared.flatMap(claudeFiles).map((p) => p.path))
  const parents = new Set(shared.map((w) => path.dirname(w)))
  return [
    ...denyWrite.filter((p) => !named.has(p.path)),
    ...[...parents].flatMap((dir) => claudeFiles(path.join(dir, ANY)))
  ].map((p) => denyRule('Edit', p).replace(ANY, '*'))
}

/** Quote for `sh`: the data folder of macOS has a space in it. */
function shQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`
}

/** The record's folder and file stem (contracts §4). */
export function recordBase(userData: string, botId: string, recordId: string): string {
  return path.join(userData, 'bot-sessions', botId, recordId)
}

/** The gate's own two hooks, added after the bridge's: they note each session start and finished turn. */
function withRecordHooks(input: GateInput): Record<string, unknown> {
  const base = recordBase(input.userData, input.bot.id, input.recordId)
  const append = (suffix: string): unknown => ({
    hooks: [
      { type: 'command', command: `${SYSTEM_PATH}; { cat; echo; } >> ${shQuote(base + suffix)}` }
    ]
  })
  const bridge = input.hooks ?? {}
  const listOf = (event: string): unknown[] => {
    const v = bridge[event]
    return Array.isArray(v) ? v : []
  }
  return {
    ...bridge,
    SessionStart: [...listOf('SessionStart'), append('.starts')],
    Stop: [...listOf('Stop'), append('.turns')]
  }
}

/**
 * Harnu's status line (`statusline.ts`), which an ordinary session finds in the operator's settings and a bot's
 * does not load. Claude Code runs it outside the sandbox, as it does the hooks, so it too takes nothing from the
 * session, and it writes in the data folder, which is closed to bots. It prints nothing. The file is made once all
 * of the text is there: Harnu reads a file as soon as it appears, and takes it away.
 */
const statusLine = (inbox: string): unknown => ({
  type: 'command',
  command: `${SYSTEM_PATH}; said=$(cat); printf %s "$said" > ${shQuote(`${inbox}/`)}"$(date +%s%N)-$$.json"`
})

/**
 * What Claude Code signs in with, when it is in the environment: taken away from every command. Not by
 * `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, which on Linux also opens `~/.ssh` and `~/.aws` to commands, and takes
 * away what a project needs (`NPM_TOKEN`, a database's address).
 */
const SIGN_IN_VARIABLES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_AWS_API_KEY',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
  'ANTHROPIC_IDENTITY_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN'
]

/**
 * This computer by the names and addresses it always has. The sandbox itself reads `127.1`, `0x7f.0.0.1`,
 * `::ffff:127.0.0.1` and the like as one of these. `fe80:1::1` is how macOS also takes `fe80::1%lo0`.
 * On Linux the rest of 127.0.0.0/8 stays open: no setting takes a range (measured, 2.1.358; ADR-0030).
 */
export const LOOPBACK: readonly string[] = [
  'localhost',
  '*.localhost',
  '127.0.0.1',
  '0.0.0.0',
  '[::1]',
  '[::]',
  '[fe80::1]',
  '[fe80:1::1]'
]

/** Whether the agent may be opened: only with this computer blocked, by address and by name. */
const agentMayOpen = (n: NetworkFacts): boolean =>
  n.agentSocket !== null && n.allAddresses && !n.proxy

/**
 * Every site is allowed: outside the bypass the sandbox refuses the ones not named. That alone also opened every
 * port of this computer, through Claude Code's own proxy, so this computer is denied by name, and a denial wins.
 * With the SSH agent open and an SSH server here, a bot could otherwise sign in and be out of the sandbox.
 */
function networkSettings(n: NetworkFacts): Record<string, string[]> {
  return {
    allowedDomains: ['*'],
    deniedDomains: [...new Set([...LOOPBACK, ...n.ownAddresses])],
    ...(agentMayOpen(n) ? { allowUnixSockets: [n.agentSocket!] } : {})
  }
}

export function buildGate(input: GateInput): Gate {
  const { column, home, workFolder } = input
  const shell = hasShell(column)
  const child = column === 'child'
  const tools = toolsFor(column, input.webSwitch)
  const verbs = child ? [] : input.verbs
  const notes = child ? [] : NOTES.map((n) => folder(home, n))
  const denyWrite = protectedFromWriting(input)
  const denyRead = protectedFromReading(input)

  const settings: Record<string, unknown> = {
    permissions: {
      allow: [
        ...[...notes, ...(shell ? [folder(workFolder)] : [])].map((p) => allowRule('Edit', p)),
        ...tools.filter((t) => !WRITES_FILES.includes(t)),
        ...verbs.map((v) => `mcp__harnu__${v}`)
      ],
      deny: [
        ...editRules(denyWrite, input.otherWorktrees),
        ...denyRead.map((p) => denyRule('Read', p)),
        // On Linux Claude Code's own environment, its sign-in included, is a file there. Commands need `/proc`,
        // and the sandbox gives them one of their own.
        'Read(//proc/**)'
      ],
      disableBypassPermissionsMode: 'disable'
    },
    ...(shell
      ? {
          sandbox: {
            enabled: true,
            failIfUnavailable: true,
            autoAllowBashIfSandboxed: true,
            allowUnsandboxedCommands: false,
            filesystem: {
              // The folder a session works in is writable by default; a general bot's home is that folder.
              allowWrite: workFolder === home ? [] : notes.map((p) => p.path),
              denyWrite: denyWrite.map((p) => p.path),
              denyRead: denyRead.map((p) => p.path),
              allowRead: input.privatePaths.flatMap((p) =>
                (p.opens ?? []).map((name) => path.join(p.path, name))
              )
            },
            credentials: { envVars: SIGN_IN_VARIABLES.map((name) => ({ name, mode: 'deny' })) },
            network: networkSettings(input.network)
          }
        }
      : {}),
    hooks: withRecordHooks(input),
    ...(input.statusInbox !== null ? { statusLine: statusLine(input.statusInbox) } : {}),
    ...(input.hooks ? { preferredNotifChannel: 'notifications_disabled' } : {})
  }

  return {
    settings,
    flags: [
      '--settings',
      JSON.stringify(settings),
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--permission-mode',
      'default',
      '--tools',
      tools.join(',')
    ],
    accepts: {
      mcpConfigDir: verbs.length > 0 ? path.join(input.userData, SCOPED_MCP_DIR) : null,
      pluginRoot: path.join(input.userData, BOT_SKILLS)
    },
    network: shell ? input.network : null
  }
}

/** The longest argument Linux takes: 128 KiB with the zero at its end. macOS has a limit for all of them only. */
export const ARGUMENT_LIMIT = 128 * 1024 - 1

/**
 * The same gate with its settings in `file`, which must hold {@link settingsText} when the session starts. As an
 * argument they grew with every project and worktree, past what Linux takes. Claude Code reads the file once,
 * when it starts (measured, 2.1.358).
 */
export function gateInFile(gate: Gate, file: string): Gate {
  const at = gate.flags.indexOf('--settings') + 1
  return { ...gate, file, flags: gate.flags.map((f, i) => (i === at ? file : f)) }
}

/** What the settings file of a gate holds. */
export const settingsText = (gate: Gate): string => JSON.stringify(gate.settings)

/** The largest settings file Claude Code reads (measured, 2.1.358). It does not start with a larger one. */
export const SETTINGS_LIMIT = 2 * 1024 * 1024
/** What the sandbox of macOS takes for each command, 1 MiB with the command and its environment, less room for those. */
const PROFILE_LIMIT = 800 * 1024
/**
 * Mounts the sandbox of Linux makes for a gate. It stops at 3,000 (sandbox-runtime 0.0.84: 9,000 arguments,
 * three for each); the rest is for the ones Claude Code adds in a project and in the repositories inside it.
 */
const MOUNT_LIMIT = 2500

/** The places the sandbox closes for a command: for writing, and for reading. */
function closedLists(gate: Gate): [string[], string[]] {
  const { sandbox } = gate.settings as {
    sandbox?: { filesystem: { denyWrite: string[]; denyRead: string[] } }
  }
  return sandbox ? [sandbox.filesystem.denyWrite, sandbox.filesystem.denyRead] : [[], []]
}

/** What the gate closes, for writing and for reading: without a sandbox, that is what its rules name. */
export function closedPlaces(gate: Gate): string[] {
  const places = closedLists(gate).flat()
  const { deny } = (gate.settings as { permissions: { deny: string[] } }).permissions
  return places.length > 0 ? places : deny
}

/**
 * Whether there are more places to close than Claude Code takes. Its settings file has a limit, in every
 * column. The sandbox has a smaller one, because the rules go with every command again: on macOS that is a
 * text, which names each place twice and each folder above one, once for writing and twice for reading
 * (measured, 2.1.358); on Linux a mount for each place, and one for each folder above it in `workFolder`, where
 * commands may write. Over that one a session would start, and could do nothing.
 */
export function tooManyPlaces(gate: Gate, platform: NodeJS.Platform, workFolder: string): boolean {
  if (Buffer.byteLength(settingsText(gate)) > SETTINGS_LIMIT) return true
  const [write, read] = closedLists(gate)
  if (platform === 'linux') {
    const places = [...write, ...read]
    const above = new Set(places.flatMap(foldersAbove).filter((p) => isInside(workFolder, p)))
    return places.length + above.size > MOUNT_LIMIT
  }
  return profileSize(write, 1) + profileSize(read, 2) > PROFILE_LIMIT
}

function profileSize(places: readonly string[], timesAbove: number): number {
  // `  (subpath "…")`, on a line of its own.
  const size = (all: Iterable<string>): number =>
    [...all].reduce((n, p) => n + Buffer.byteLength(p) + 15, 0)
  return 2 * size(places) + timesAbove * size(new Set(places.flatMap(foldersAbove)))
}

// ---- The home -------------------------------------------------------------------------------

export interface HomeFacts {
  home: string
  /** From `lstat`: the home, `bot.md`, the three folders, and what is in them. */
  entries: { path: string; kind: 'file' | 'folder' | 'link' | 'missing'; links: number }[]
}

/**
 * Whether a home may be used, and which notes to leave out. A rule is written for a path, so a link at
 * the home, `bot.md` or a notes folder would put the real file outside it; the same goes for a `bot.md`
 * with a second hard link, whose other name no rule covers. A linked note is only skipped.
 */
export function checkHome(
  facts: HomeFacts
): { ok: true; skip: string[] } | { ok: false; path: string } {
  const folders = [facts.home, ...NOTES.map((n) => path.join(facts.home, n))]
  const rules = path.join(facts.home, 'bot.md')
  const skip: string[] = []
  for (const e of facts.entries) {
    if (folders.includes(e.path)) {
      if (e.kind === 'link' || e.kind === 'file') return { ok: false, path: e.path }
    } else if (e.path === rules) {
      if (e.kind === 'link' || e.kind === 'folder' || e.links > 1)
        return { ok: false, path: e.path }
    } else if (e.kind === 'link' || (e.kind === 'file' && e.links > 1)) {
      skip.push(e.path)
    }
  }
  return { ok: true, skip }
}

// ---- The final command line -----------------------------------------------------------------

/** Flags a bot session may carry besides the gate's. A closed list: an unknown flag is a problem. */
const PLAIN_FLAGS: readonly string[] = [
  '-p',
  '--print',
  '--verbose',
  '--fork-session',
  '--no-session-persistence'
]
const VALUE_FLAGS: readonly string[] = [
  CLAUDE_HEADLESS_FLAG.model,
  CLAUDE_HEADLESS_FLAG.effort,
  '--name',
  '--session-id',
  '--resume',
  CLAUDE_HEADLESS_FLAG.outputFormat,
  '--disallowedTools'
]
/** Free text: the value may start with a dash. */
const TEXT_FLAGS: readonly string[] = ['--system-prompt', '--append-system-prompt']

function isInside(root: string, p: string): boolean {
  return path.resolve(p) === p && p.startsWith(root + path.sep)
}

/**
 * What is wrong with the network of the final settings, whatever built them. An open socket that is not the SSH
 * agent, or the agent without this computer blocked, would each be a way out of the sandbox.
 */
function networkProblems(settings: string, facts: NetworkFacts | null): string[] {
  let sandbox: { network?: Record<string, unknown> } | undefined
  try {
    sandbox = (JSON.parse(settings) as { sandbox?: typeof sandbox }).sandbox
  } catch {
    return [] // not the gate's text, which is a problem already
  }
  if (!sandbox) return []
  const { allowedDomains: _any, deniedDomains, allowUnixSockets, ...rest } = sandbox.network ?? {}
  const denied = Array.isArray(deniedDomains) ? deniedDomains : []
  const problems = Object.keys(rest).map((k) => `the network of the sandbox has ${k}`)
  if (!LOOPBACK.every((a) => denied.includes(a))) problems.push('this computer is not blocked')
  if (!(facts?.ownAddresses ?? []).every((a) => denied.includes(a)))
    problems.push('an address of this computer is not blocked')
  if (allowUnixSockets !== undefined) {
    const [socket, ...more] = Array.isArray(allowUnixSockets) ? allowUnixSockets : []
    if (!facts || !socket || more.length > 0 || socket !== facts.agentSocket)
      problems.push('a socket other than the SSH agent is open')
    else if (facts.proxy) problems.push('the SSH agent is open with a proxy')
    else if (!facts.allAddresses)
      problems.push('the SSH agent is open and not every address of this computer is known')
  }
  return problems
}

/**
 * The reasons a final command line is not the gate's. Empty means it may start. `onDisk` is what the gate's
 * settings file holds now: with one, the rules are there and not in `argv`, so it must be the whole text.
 */
export function gateProblems(
  argv: readonly string[],
  gate: Gate,
  onDisk?: string | null
): string[] {
  const problems: string[] = []
  if (gate.file !== undefined && onDisk !== settingsText(gate))
    problems.push("the settings file is not the gate's")
  const inline = gate.flags[gate.flags.indexOf('--settings') + 1]
  problems.push(...networkProblems((gate.file === undefined ? inline : onDisk) ?? '', gate.network))
  const { options } = splitOptionArgs(argv)

  // The gate's own flags, as `[flag]` or `[flag, value]`.
  const owned = new Map<string, string | undefined>()
  for (let i = 0; i < gate.flags.length; i++) {
    const next = gate.flags[i + 1]
    const takesValue = next !== undefined && !next.startsWith('--')
    owned.set(gate.flags[i], takesValue ? next : undefined)
    if (takesValue) i++
  }

  const seen = new Set<string>()
  for (let i = 0; i < options.length; i++) {
    const flag = options[i]
    if (!flag.startsWith('-')) {
      problems.push(`unexpected argument: ${flag.slice(0, 80)}`)
      continue
    }
    if (owned.has(flag)) {
      if (seen.has(flag)) problems.push(`${flag} twice`)
      seen.add(flag)
      const want = owned.get(flag)
      if (want !== undefined && options[++i] !== want) problems.push(`${flag} is not the gate's`)
      continue
    }
    if (PLAIN_FLAGS.includes(flag)) continue
    if (TEXT_FLAGS.includes(flag)) {
      if (options[++i] === undefined) problems.push(`${flag} without a value`)
      continue
    }
    const value = options[i + 1]
    const valueOk = value !== undefined && !value.startsWith('-')
    if (VALUE_FLAGS.includes(flag)) {
      if (valueOk) i++
      else problems.push(`${flag} without a value`)
      continue
    }
    if (flag === '--mcp-config') {
      const dir = gate.accepts.mcpConfigDir
      if (!valueOk || dir === null || seen.has(flag) || !isInside(dir, value)) {
        problems.push(`${flag} is not Harnu's`)
      }
      seen.add(flag)
      if (valueOk) i++
      continue
    }
    if (flag === '--plugin-dir') {
      if (!valueOk || !isInside(gate.accepts.pluginRoot, value)) {
        problems.push(`${flag} is not Harnu's`)
      }
      if (valueOk) i++
      continue
    }
    problems.push(`${flag.split('=')[0]} is not allowed`)
    if (valueOk) i++
  }
  for (const flag of owned.keys()) if (!seen.has(flag)) problems.push(`${flag} is missing`)
  return problems
}

/** Put the gate's flags before the `--` separator of a command line. */
export function withGate(argv: readonly string[], gate: Gate): string[] {
  const { options, promptTail } = splitOptionArgs(argv)
  return [...options, ...gate.flags, ...promptTail]
}
