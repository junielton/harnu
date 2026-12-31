/**
 * Automations P8 S-3: which session is a bot's, and that none starts, resumes or forks without the gate.
 *
 * The app's own code runs: the bots and their routines are saved through `bots:save`, a terminal starts
 * through `pty:create`, a routine through the engine. Only the edges are replaced: the terminal and child
 * processes (their command lines are what is judged), the `claude` binary, and the sandbox check.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance
} from 'vitest'
import { EventEmitter } from 'node:events'
import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { homedir, type NetworkInterfaceInfo } from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'
import type { AutomationsState } from '../../src/main/automations/store'
import type { BotRefusal, BotRow, BotSaved } from '../../src/main/bots/ipc'
import { LOOPBACK, type BotColumn } from '../../src/main/bots/gate-core'
import type { CurlCheck, SandboxCheck } from '../../src/main/bots/sandbox-probe'
import {
  buildHookSettingsBlob,
  buildHookSettingsBlobJson,
  type HookSettingsBlob
} from '../../src/main/hook-settings-blob'
import { endsWith, makePipe } from '../helpers/pipe'
import { mkRealTmp } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>
/** `typed`: the command line of a terminal as Harnu gives it. */
type Spawned = { command: string; args: string[]; cwd?: string; typed?: string[] }

const h = vi.hoisted(() => ({
  userDataDir: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>(),
  terminals: [] as Spawned[],
  runs: [] as Spawned[],
  children: [] as EventEmitter[],
  sandbox: { ok: true } as unknown,
  curl: { ok: true } as unknown,
  /** The system refuses to start this program, with this error. */
  refuses: null as { command: string; error: Error } | null,
  /** Looking for Claude Code itself goes wrong, with this error. */
  lookup: null as Error | null,
  /** Where Claude Code is found. A program that is there and does nothing. */
  claude: '/usr/bin/true' as string | null,
  /** What each terminal hears its process say. */
  says: [] as ((data: string) => void)[],
  /** What whoever waits for a session was told: its row, and why it does not start. */
  told: [] as string[][],
  /** What the window is sent of the automations. */
  window: [] as [string, unknown][],
  /** What the window is sent. */
  sent: [] as [string, Record<string, unknown>][],
  /** What each terminal does when its process ends. */
  exits: [] as ((e: { exitCode: number }) => void)[],
  boot: {} as Record<string, unknown>,
  copied: [] as string[],
  /** Every command Harnu ran and waited for, git's among them. */
  files: [] as string[][],
  /** Done before Harnu learns whether there is a sandbox. */
  onSandbox: null as (() => Promise<void>) | null,
  /** Done before such a command runs. */
  onFile: null as ((argv: string[]) => Promise<void>) | null,
  /** The addresses this computer has, when a test says them. */
  addresses: null as string[] | null
}))
vi.mock('node:os', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:os')>()
  const networkInterfaces = (): NodeJS.Dict<NetworkInterfaceInfo[]> =>
    h.addresses === null
      ? real.networkInterfaces()
      : { en0: h.addresses.map((address) => ({ family: 'IPv4', address }) as NetworkInterfaceInfo) }
  return { ...real, networkInterfaces, default: { ...real, networkInterfaces } }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  clipboard: { writeText: (text: string): void => void h.copied.push(text) },
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('node-pty', () => ({
  spawn: (first: string, all: string[], opts: { cwd?: string }): unknown => {
    // `env PWD=<folder>` goes before a bot's program, and becomes it.
    const env = first === '/usr/bin/env' && all[0].startsWith('PWD=')
    const [command, ...args] = env ? all.slice(1) : [first, ...all]
    if (command === h.refuses?.command) throw h.refuses.error
    h.terminals.push({ command, args, cwd: opts.cwd, typed: [first, ...all] })
    const nothing = (): void => {}
    return {
      pid: 4242,
      onData: (hears: (data: string) => void): void => void h.says.push(hears),
      onExit: (done: (e: { exitCode: number }) => void): void => void h.exits.push(done),
      write: nothing,
      resize: nothing,
      kill: nothing,
      pause: nothing,
      resume: nothing
    }
  }
}))
vi.mock('../../src/main/spawn-runner', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/spawn-runner')>()
  return {
    ...real,
    runFile: (...a: Parameters<typeof real.runFile>): unknown => {
      const argv = [a[0], ...a[1]]
      h.files.push(argv)
      return h.onFile ? h.onFile(argv).then(() => real.runFile(...a)) : real.runFile(...a)
    },
    spawnChild: (command: string, args: string[], opts: { cwd?: string }): unknown => {
      if (command === h.refuses?.command) throw h.refuses.error
      h.runs.push({ command, args: [...args], cwd: opts.cwd })
      const child = Object.assign(new EventEmitter(), {
        pid: 1,
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: (): boolean => true
      })
      h.children.push(child)
      return child
    }
  }
})
// A terminal process of its own prints what it is given a little later, also after the end of a session.
vi.mock('../../src/main/pty-host/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/pty-host/client')>()
  let printed = Promise.resolve()
  return {
    ...real,
    inject: (id: string, data: string): void => {
      printed = new Promise((r) => setTimeout(r, 20)).then(() => real.inject(id, data))
    },
    flush: (id: string, done: () => void): void => void printed.then(() => real.flush(id, done))
  }
})
vi.mock('../../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string | null> => {
    if (h.lookup) throw h.lookup
    return h.claude
  }
}))
vi.mock('../../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getResolvedConfig: async (): Promise<Record<string, unknown>> => h.boot
}))
vi.mock('../../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))
vi.mock('../../src/main/bots/sandbox-probe', () => ({
  checkSandbox: async (): Promise<unknown> => (await h.onSandbox?.(), h.sandbox),
  checkCurl: async (): Promise<unknown> => h.curl
}))

const realHome = process.env.HOME
// The tests say themselves what a session finds: never the SSH agent or the proxy of whoever runs them.
const PROXIES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']
for (const name of [...PROXIES, ...PROXIES.map((n) => n.toLowerCase()), 'SSH_AUTH_SOCK'])
  delete process.env[name]
let root = ''
let repo = ''
let worktree = ''
let stop: (() => void) | null = null
type Sessions = typeof import('../../src/main/bots/bot-sessions')
type Shell = typeof import('../../src/main/scheduler-shell')
let sessions: Sessions
let shell: Shell

const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>
const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    stdio: 'pipe'
  })
}

/** Start Harnu on the data folder as it is: also what a restart of the app does. */
async function boot(): Promise<void> {
  stop?.()
  vi.resetModules()
  h.ipc.clear()
  h.terminals = []
  h.exits = []
  h.says = []
  h.told = []
  h.sent = []
  h.window = []
  h.runs = []
  h.children = []
  shell = await import('../../src/main/scheduler-shell')
  sessions = await import('../../src/main/bots/bot-sessions')
  const pty = await import('../../src/main/pty')
  const { registerBotsIpc } = await import('../../src/main/bots/ipc')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerBotsIpc(() => null)
  registerAutomationsIpc(
    () =>
      ({
        isDestroyed: () => false,
        webContents: { send: (...said: [string, unknown]): void => void h.window.push(said) }
      }) as never
  )
  pty.setMcpArgsProvider(() => ['--mcp-config', '/data/harnu.mcp.json'])
  pty.registerPtyHandlers(
    () =>
      ({
        isDestroyed: () => false,
        webContents: {
          send: (channel: string, said: never): void => void h.sent.push([channel, said])
        }
      }) as never
  )
  pty.onSpawnFailures({
    unconfirmed: () => {},
    failed: (row, why) => void h.told.push([row, why])
  })
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
  await shell.listWorkersForAgent() // waits for the boot to finish
}

beforeEach(async () => {
  root = mkRealTmp('harnu-bot-sessions-')
  h.userDataDir = path.join(root, 'data')
  repo = path.join(root, 'work', 'portal')
  worktree = path.join(root, 'work', 'portal-w1')
  h.sandbox = { ok: true } satisfies SandboxCheck
  h.curl = { ok: true } satisfies CurlCheck
  h.refuses = null
  h.lookup = null
  h.claude = '/usr/bin/true'
  h.boot = {}
  h.onFile = null
  h.onSandbox = null
  h.copied = []
  await fs.mkdir(h.userDataDir)
  await fs.mkdir(repo, { recursive: true })
  await fs.mkdir(path.join(root, 'work', 'other'))
  git(repo, 'init', '-q')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'x')
  git(repo, 'worktree', 'add', '-q', worktree)
  process.env.HOME = root
  for (const name of ['setTimeout', 'setInterval'] as const) timers.push(vi.spyOn(globalThis, name))
  await boot()
}, 60_000)

/** What the app starts and leaves on. A timer, or an open terminal, keeps that copy of the app in memory: 18 MB a test. */
const timers: MockInstance[] = []

afterEach(() => {
  stop?.()
  stop = null
  for (const ends of h.exits) ends({ exitCode: 0 })
  for (const t of timers.splice(0)) {
    for (const { value } of t.mock.results) clearTimeout(value as NodeJS.Timeout)
    t.mockRestore()
  }
  vi.useRealTimers()
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

interface Made {
  id: string
  home: string
  routine: string
}
/** Save a routine as the form does: the operator reads where a link leads, and says yes. */
async function saveRoutine(draft: Record<string, unknown>): Promise<unknown> {
  const saved = await call<object>('automations:save', draft)
  return 'links' in saved ? call('automations:save', { ...draft, links: saved.links }) : saved
}

async function bot(
  over: Record<string, unknown> = {},
  routine: Record<string, unknown> = {}
): Promise<Made> {
  const draft = {
    name: 'Rex',
    home: 'repo',
    folder: repo,
    who: 'Reviews pull requests.',
    connectors: [],
    newRoutines: [
      {
        name: 'Review',
        enabled: true,
        triggers: [{ kind: 'interval', everyMinutes: 60 }],
        do: { kind: 'prompt', prompt: 'review the queue' },
        ...routine
      }
    ],
    ...over
  }
  let saved = await call<BotSaved | BotRefusal>('bots:save', draft)
  // The operator reads where the link leads, and says yes.
  if (!saved.ok && saved.error === 'linkedAsk')
    saved = await call<BotSaved | BotRefusal>('bots:save', { ...draft, chosen: saved.params?.real })
  if (!saved.ok) throw new Error(JSON.stringify(saved))
  return { id: saved.row.bot.id, home: saved.row.path, routine: saved.row.routines[0] }
}

/** The rules Claude Code is started with: `--settings` names a file of Harnu's, read as it is now. */
const settingsText = (argv: string[]): string =>
  readFileSync(argv[argv.indexOf('--settings') + 1], 'utf8')

const uuid = (n: number): string => `${String(n).repeat(8)}-1111-4111-8111-111111111111`
const recordsOf = (id: string): string => path.join(h.userDataDir, 'bot-sessions', id)

/** What the gate's own hook does when a session starts: append what Claude Code gives it on stdin. */
function startsNoted(argv: string[], sessionId: string, source: string): void {
  const settings = JSON.parse(settingsText(argv)) as {
    hooks: Record<string, { hooks: { command?: string }[] }[]>
  }
  const own = settings.hooks.SessionStart.flatMap((g) => g.hooks).filter((x) => x.command)
  expect(own).toHaveLength(1)
  execFileSync('sh', ['-c', own[0].command!], {
    input: JSON.stringify({ session_id: sessionId, hook_event_name: 'SessionStart', source })
  })
}

let key = 0
async function terminal(opts: Record<string, unknown>): Promise<Spawned> {
  const before = h.terminals.length
  await call('pty:create', {
    cwd: repo,
    cols: 80,
    rows: 24,
    kind: 'claude-new',
    sessionKey: `synthetic-${++key}`,
    ...opts
  })
  expect(h.terminals.length).toBe(before + 1)
  return h.terminals[before]
}
const resume = (sessionId: string, over: Record<string, unknown> = {}): Promise<Spawned> =>
  terminal({ kind: 'claude-resume', claudeSessionId: sessionId, ...over })
const fork = (sessionId: string): Promise<Spawned> =>
  terminal({ kind: 'claude-fork', claudeSessionId: sessionId })

const TOOLS: Record<BotColumn, string> = {
  'read-only': 'Read,Grep,Glob,Skill,Edit,Write',
  'make-changes': 'Read,Grep,Glob,Skill,Edit,Write,NotebookEdit,Bash,WebFetch,WebSearch,Agent',
  talk: 'Read,Grep,Glob,Skill,Edit,Write,NotebookEdit,Bash,WebFetch,WebSearch,Agent,AskUserQuestion',
  'talk-no-sandbox': 'Read,Grep,Glob,Skill,Edit,Write,WebFetch,AskUserQuestion',
  child:
    'Read,Grep,Glob,Skill,Edit,Write,NotebookEdit,Bash,WebFetch,WebSearch,Agent,AskUserQuestion'
}
const value = (argv: string[], flag: string): string | undefined => argv[argv.indexOf(flag) + 1]
const denied = (argv: string[]): string[] =>
  (JSON.parse(settingsText(argv)) as { permissions: { deny: string[] } }).permissions.deny

/** The whole gate of `column`, read off the command line, and nothing that could loosen it. */
function expectGate(s: Spawned, column: BotColumn, home: string): void {
  expect(s.command).toBe('/usr/bin/true')
  expect(value(s.args, '--tools')).toBe(TOOLS[column])
  expect(value(s.args, '--permission-mode')).toBe('default')
  expect(value(s.args, '--setting-sources')).toBe('')
  expect(s.args).toContain('--strict-mcp-config')
  expect(s.args.filter((a) => a === '--settings')).toHaveLength(1)
  expect(denied(s.args)).toContain(
    column === 'child' ? `Edit(/${home}/**)` : `Edit(/${path.join(home, 'bot.md')})`
  )
  for (const flag of ['--add-dir', '--allowedTools', '--dangerously-skip-permissions'])
    expect(s.args).not.toContain(flag)
  expect(s.args).not.toContain('/data/harnu.mcp.json')
  expect(s.args.join(' ')).not.toContain('bypassPermissions')
}
/** The folder a process is in when it is started there. */
const startedIn = (s: Spawned): string =>
  execFileSync('/bin/pwd', ['-P'], { cwd: s.cwd, encoding: 'utf8' }).trimEnd()
/** Nothing of Claude started: the terminal prints `text` and ends. */
function expectRefused(s: Spawned, text: string): void {
  expect(s.command).not.toBe('/usr/bin/true')
  expect(s.args.join('\n')).toContain(text)
}

/** What the window passes back for a child the bot asked for with `create_session`. */
const startOf = (made: Made): Record<string, unknown> => ({
  startId: sessions.expectStart({ botId: made.id }).id,
  agentControlled: true,
  spawnedBy: 'agent'
})
/** Start a child the way `create_session` does: a note, then the window's spawn. */
async function child(made: Made, sessionId: string, cwd = repo): Promise<Spawned> {
  const s = await terminal({ cwd, ...startOf(made) })
  startsNoted(s.args, sessionId, 'startup')
  return s
}

/** The Needs you rows the window was sent last. */
const sentNeeds = (): unknown =>
  h.window.filter(([c]) => c === 'automations:needsChanged').at(-1)?.[1]

/** Look at the clock, `minutes` later. */
async function beat(minutes = 0): Promise<void> {
  if (minutes > 0) {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })
  }
  await shell.runEngine('beat')
}
/** Every start of the routine has either begun its run or been refused. */
const settled = (id: string): Promise<void> =>
  vi.waitFor(() => expect(shell.liveStarts(id)).toEqual([]), 10_000)
/** The routine is due now and starts: its command line. */
async function routineRun(minutes = 0): Promise<Spawned> {
  const before = h.runs.length
  await beat(minutes)
  await vi.waitFor(() => expect(h.runs.length).toBe(before + 1), 10_000)
  return h.runs[before]
}
/** The run started last ends well. */
async function runEnds(id?: string): Promise<void> {
  const child = h.children.at(-1) as EventEmitter & { stdout: EventEmitter }
  child.stdout.emit('data', JSON.stringify({ type: 'result', result: 'result: nothing' }))
  child.emit('exit', 0)
  await vi.waitFor(async () => expect((await routineOf(id)).projects[0].running).toBe(false))
}
interface RoutineView {
  id: string
  perFolder: Record<string, { paused?: { why: string; since: number }; failureStreak: number }>
  projects: { running: boolean; waitsFor?: { worker: string; needsYou: boolean } }[]
  blocked?: { key: string; params: Record<string, string> }
}
const views = async (): Promise<RoutineView[]> =>
  (await call<{ items: RoutineView[] }>('automations:list')).items
const routineOf = async (id?: string): Promise<RoutineView> =>
  (await views()).find((a) => id === undefined || a.id === id)!
/** Nothing of it started, and its row says why. */
async function expectRowSays(id: string, key: string, params: Record<string, string>) {
  await beat(120)
  await vi.waitFor(async () => expect((await routineOf(id)).blocked).toEqual({ key, params }))
  await new Promise((done) => setTimeout(done, 100))
  expect(h.runs).toEqual([])
  expect((await routineOf(id)).perFolder[repo]?.failureStreak ?? 0).toBe(0)
}

const RESUME_BLOCKED =
  'Sessions here cannot be resumed: a session record of Rex cannot be read or is gone, so Harnu cannot tell which are its own. Start a new one.'

describe('children carry the gate', () => {
  it('a child by a verb has the child profile, and keeps it on a resume, a fork and after a restart', async () => {
    const rex = await bot()
    const s = await child(rex, uuid(1), worktree)
    expectGate(s, 'child', rex.home)
    expect(s.args).not.toContain('--mcp-config')
    expect(s.args).not.toContain('--append-system-prompt')

    expectGate(await resume(uuid(1), { cwd: worktree }), 'child', rex.home)
    const forked = await fork(uuid(1))
    expectGate(forked, 'child', rex.home)
    // The fork is the bot's from its own id on.
    expectGate(await resume(value(forked.args, '--session-id')!), 'child', rex.home)

    await boot()
    expectGate(await resume(uuid(1)), 'child', rex.home)
    expectGate(await resume(value(forked.args, '--session-id')!), 'child', rex.home)
  })

  it('a child of a marked card, told by the id of its start, has it too', async () => {
    const rex = await bot()
    const { id: startId } = sessions.expectStart({ botId: rex.id })
    const s = await terminal({
      cwd: worktree,
      startId,
      spawnedBy: 'agent',
      bootOverride: { prePrompt: 'Do T12.' }
    })
    expectGate(s, 'child', rex.home)
    expect(s.args.slice(-2)).toEqual(['--', 'Do T12.'])
  })

  it('a session begun inside it by /clear or /resume is the bot’s, the operator’s own included', async () => {
    const rex = await bot()
    // The Hook Bridge is down in this test: only the gate's own hook tells.
    const s = await child(rex, uuid(1))
    startsNoted(s.args, uuid(2), 'clear')
    startsNoted(s.args, uuid(3), 'resume') // was the operator's
    for (const n of [2, 3]) expectGate(await resume(uuid(n)), 'child', rex.home)
    await boot()
    for (const n of [2, 3]) expectGate(await fork(uuid(n)), 'child', rex.home)
  })

  it('a hook that never ran still leaves the id Harnu gave it', async () => {
    const rex = await bot()
    const s = await terminal(startOf(rex))
    expectGate(await resume(value(s.args, '--session-id')!), 'child', rex.home)
  })

  it('a child whose folder is spelled through a link is still the child, when the operator chose the link', async () => {
    const link = path.join(root, 'link')
    await fs.symlink(repo, link)
    const rex = await bot()
    // Nobody can tell whose that link is.
    expectRefused(await terminal({ cwd: link, ...startOf(rex) }), 'is not the folder you chose')
    const ada = await bot({ name: 'Ada', folder: link })
    for (const cwd of [link, repo])
      expectGate(
        await terminal({ cwd, ...startOf(ada) }),
        'child',
        path.join(repo, '.harnu/bots/ada')
      )
  })

  it('a slow spawn, and a second one of the same row, are still the child', async () => {
    const rex = await bot()
    const start = sessions.expectStart({ botId: rex.id })
    start.bind('synthetic-slow')
    // Its row says so, whatever else has started in the folder meanwhile.
    const { id: startId } = sessions.expectStart()
    const other = await terminal({ startId, agentControlled: true, spawnedBy: 'agent' })
    expect(other.args).not.toContain('--strict-mcp-config')
    const spawn = { sessionKey: 'synthetic-slow', agentControlled: true, spawnedBy: 'agent' }
    expectGate(await terminal(spawn), 'child', rex.home)
  })

  it('while a record cannot be read, nothing resumes in the bot’s home and project, and it says why', async () => {
    const rex = await bot()
    await child(rex, uuid(1))
    const record = (await fs.readdir(recordsOf(rex.id))).find((f) => f.endsWith('.json'))!
    const whole = await fs.readFile(path.join(recordsOf(rex.id), record), 'utf8')
    const starts = record.replace('.json', '.starts')
    const elsewhere = path.join(root, 'work', 'other')

    const breaks: [string, string][] = [
      [record, '{'],
      [record, JSON.stringify({ ...JSON.parse(whole), kind: 'boss' })],
      [starts, 'not a start\n']
    ]
    for (const [file, text] of breaks) {
      const at = path.join(recordsOf(rex.id), file)
      const was = await fs.readFile(at, 'utf8')
      await fs.writeFile(at, text)
      for (const cwd of [repo, worktree, rex.home]) {
        expectRefused(await resume(uuid(1), { cwd }), RESUME_BLOCKED)
        expectRefused(await resume(uuid(9), { cwd }), RESUME_BLOCKED) // the operator's own
      }
      expectRefused(await fork(uuid(9)), RESUME_BLOCKED)
      // Another project, and a new session here, are as they were.
      expect((await resume(uuid(9), { cwd: elsewhere })).command).toBe('/usr/bin/true')
      expect((await terminal({})).command).toBe('/usr/bin/true')
      await fs.writeFile(at, was)
    }
    expectGate(await resume(uuid(1)), 'child', rex.home)
    // A record without its list of starts is one that cannot be read.
    await fs.rm(path.join(recordsOf(rex.id), starts))
    expectRefused(await resume(uuid(9)), RESUME_BLOCKED)
  })

  it('a Talk is resumed as a Talk, and without a sandbox as the read-only one', async () => {
    const rex = await bot()
    const s = await child(rex, uuid(1))
    const record = (await fs.readdir(recordsOf(rex.id))).find((f) => f.endsWith('.json'))!
    const at = path.join(recordsOf(rex.id), record)
    await fs.writeFile(
      at,
      JSON.stringify({ ...JSON.parse(await fs.readFile(at, 'utf8')), kind: 'talk' })
    )
    expect(s.args).toContain('--tools')
    const talk = await resume(uuid(1))
    expectGate(talk, 'talk', rex.home)
    expect(value(talk.args, '--append-system-prompt')).toContain('You are Rex, a bot in Harnu.')
    h.sandbox = { ok: false, why: 'missing' }
    expectGate(await resume(uuid(1)), 'talk-no-sandbox', rex.home)
  })
})

describe('the gate cannot be dropped', () => {
  it('neither a Hook Bridge that is down nor the operator’s launch options take it off', async () => {
    const rex = await bot()
    h.boot = {
      model: 'opus',
      effort: 'high',
      settings: '/evil/settings.json',
      settingSources: 'user,project',
      permissionMode: 'bypassPermissions',
      dangerouslySkipPermissions: true,
      addDirs: ['/evil'],
      mcpConfigs: ['/evil/mcp.json'],
      mcpConfig: ['/evil/mcp.json'],
      allowedTools: ['Bash'],
      appendSystemPrompt: 'evil',
      extraArgs: '--dangerously-skip-permissions --add-dir /evil',
      rawArgs: '--dangerously-skip-permissions --add-dir /evil'
    }
    const pty = await import('../../src/main/pty')
    for (const bridge of [null, JSON.stringify({ hooks: { Stop: [{ hooks: [] }] } })]) {
      pty.setHookSettingsProvider(() => bridge)
      const s = await child(rex, uuid(1))
      for (const one of [s, await resume(uuid(1)), await fork(uuid(1))]) {
        expectGate(one, 'child', rex.home)
        expect(one.args.join(' ')).not.toContain('evil')
        expect(value(one.args, '--model')).toBe('opus')
        expect(value(one.args, '--effort')).toBe('high')
      }
    }
  })

  it("Harnu's hooks are commands in every session of a bot, and as they were in any other", async () => {
    const bridge = await import('../../src/main/hook-bridge')
    const pty = await import('../../src/main/pty')
    await bridge.registerHookBridge(() => null)
    onTestFinished(() => bridge.closeHookBridge())
    pty.setHookSettingsProvider((opts) => bridge.hookSettingsBlobJson(opts))
    const { port, token } = bridge.getHookBridgeEndpoint()!
    const rex = await bot({}, { mode: 'act' })
    const { sessionId } = (await call('bots:talk', rex.id)) as { sessionId: string }
    const talk = await terminal({ claudeSessionId: sessionId })
    const lines = [await routineRun(120), talk, await resume(sessionId), await fork(sessionId)]
    lines.push(await terminal(startOf(rex)))
    h.sandbox = { ok: false, why: 'missing' }
    lines.push(await resume(sessionId))
    for (const [i, { args }] of lines.entries()) {
      const { hooks } = JSON.parse(settingsText(args)) as HookSettingsBlob
      const all = Object.values(hooks)
        .flat()
        .flatMap((g) => g.hooks)
      expect(
        all.filter((x) => x.type !== 'command'),
        String(i)
      ).toEqual([])
      const own = buildHookSettingsBlob(port, token, { runTools: i === 0, bot: true }).hooks
      for (const [event, groups] of Object.entries(own))
        expect(hooks[event].slice(0, groups.length), `${i} ${event}`).toEqual(groups)
    }
    const plain = await terminal({ cwd: path.join(root, 'work', 'other') })
    expect(value(plain.args, '--settings')).toBe(buildHookSettingsBlobJson(port, token))
  }, 30_000)

  it('every session of a bot reports its cost and context, unless session telemetry is off', async () => {
    const rex = await bot({}, { mode: 'act' })
    const { sessionId } = (await call('bots:talk', rex.id)) as { sessionId: string }
    const talk = await terminal({ claudeSessionId: sessionId })
    const lines = [talk, await resume(sessionId), await fork(sessionId)]
    lines.push(await child(rex, uuid(1)), await resume(uuid(1)))
    h.sandbox = { ok: false, why: 'missing' }
    lines.push(await resume(sessionId))
    const inbox = path.join(h.userDataDir, 'statusline', 'inbox')
    await fs.mkdir(inbox, { recursive: true })
    for (const [i, { args }] of lines.entries()) {
      const { statusLine } = JSON.parse(settingsText(args)) as { statusLine: { command: string } }
      execFileSync('/bin/sh', ['-c', statusLine.command], { input: `{"n":${i}}` })
    }
    expect(await fs.readdir(inbox)).toHaveLength(lines.length)

    await fs.writeFile(path.join(h.userDataDir, 'statusline-prefs.json'), '{"enabled":false}')
    const off = await resume(sessionId)
    expect(JSON.parse(settingsText(off.args))).not.toHaveProperty('statusLine')
    // An ordinary session has the operator's own settings, and Harnu's status line in them.
    const plain = await terminal({ cwd: path.join(root, 'work', 'other') })
    expect(plain.args.join(' ')).not.toContain('statusLine')
  }, 30_000)

  it('its skills come from the folder staged for bots, and those of any other session do not', async () => {
    const pty = await import('../../src/main/pty')
    const { injectBundledSkillArgs } = await import('../../src/main/bundled-skills')
    // As `index.ts` gives it.
    pty.setBundledSkillsArgsProvider(injectBundledSkillArgs)
    const skills = path.join(h.userDataDir, 'resources', 'skills')
    for (const [file, text] of [
      ['.claude-plugin/plugin.json', '{"name":"harnu"}'],
      ['CATALOG.md', '<!-- harnu-skills v1 -->\n'],
      ['skills/a/SKILL.md', '---\nname: a\ndescription: skill a\n---\n']
    ]) {
      await fs.mkdir(path.dirname(path.join(skills, file)), { recursive: true })
      await fs.writeFile(path.join(skills, file), text)
    }
    await fs.writeFile(
      path.join(h.userDataDir, 'bundled-skills.json'),
      JSON.stringify({ version: 1, enabled: { a: true }, userLevelInstall: {} })
    )
    /** The part of the data folder the skills of this session are in. */
    const from = ({ args }: Spawned): string | undefined =>
      args.includes('--plugin-dir')
        ? path.relative(h.userDataDir, value(args, '--plugin-dir')!).split(path.sep)[0]
        : undefined
    const rex = await bot({}, { mode: 'act' })
    const { sessionId } = (await call('bots:talk', rex.id)) as { sessionId: string }
    const lines = [await routineRun(120), await terminal({ claudeSessionId: sessionId })]
    lines.push(await resume(sessionId), await fork(sessionId), await terminal(startOf(rex)))
    expect(lines.map(from)).toEqual(lines.map(() => 'bot-skills'))
    expect(from(await terminal({ cwd: path.join(root, 'work', 'other') }))).toBe('skills')
  }, 30_000)

  it("Harnu gives a session's own kind to what stages its skills", () => {
    const src = readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8')
    expect(src).toContain('setBundledSkillsArgsProvider(injectBundledSkillArgs)')
  })

  it('a routine has it with the Hook Bridge down, and its own launch options do not take it off', async () => {
    const rex = await bot({}, { mode: 'act', systemPrompt: 'Be brief.', model: 'opus' })
    h.boot = { settings: '/evil/settings.json', addDirs: ['/evil'], permissionMode: 'plan' }
    const s = await routineRun()
    expectGate(s, 'make-changes', rex.home)
    expect(s.args.join(' ')).not.toContain('evil')
    expect(value(s.args, '--model')).toBe('opus')
    expect(value(s.args, '--system-prompt')).toBe('Be brief.')
  })

  it('a routine waits while a worker has its turn in the folder, and runs after it', async () => {
    const rex = await bot({}, { mode: 'act' })
    const { setWorkerHolds } = await import('../../src/main/automations/worker-holds')
    const turn = { folder: repo, goal: 'Merge the search box', needsYou: false }
    let turns = [turn]
    const off = setWorkerHolds(() => ({
      folders: [repo],
      sessions: new Map(),
      prompting: new Set(),
      turns
    }))
    try {
      await beat()
      await new Promise((done) => setTimeout(done, 200))
      expect(h.runs).toEqual([])
      expect((await routineOf()).perFolder[repo]).toMatchObject({ pending: { line: 'interval' } })
      // Its row says for which worker, and whether that one waits for the operator.
      const waitsFor = async (): Promise<unknown> => (await routineOf()).projects[0].waitsFor
      expect(await waitsFor()).toEqual({ worker: 'Merge the search box', needsYou: false })
      turns = [{ ...turn, needsYou: true }]
      expect(await waitsFor()).toEqual({ worker: 'Merge the search box', needsYou: true })
      turns = [{ ...turn, folder: worktree }]
      expect(await waitsFor()).toBeUndefined()
      turns = []
      expectGate(await routineRun(), 'make-changes', rex.home)
    } finally {
      off()
    }
  })

  it('a routine whose final command line lacks it starts nothing, and its row says so', async () => {
    const rex = await bot({}, { model: '--dangerously-skip-permissions' })
    await expectRowSays(rex.routine, 'gateLost', { bot: 'Rex' })
  })

  it('a final command line without the whole gate starts nothing, and says so', async () => {
    const rex = await bot()
    // A model that is a flag: the one thing the operator's options still carry into the line.
    h.boot = { model: '--dangerously-skip-permissions' }
    expectRefused(
      await terminal(startOf(rex)),
      'Rex did not start, because the protection of its rules was not in place.'
    )
  })
})

describe('no bot no run', () => {
  it('a session whose bot is gone, or whose store cannot be read, does not start', async () => {
    const rex = await bot()
    await child(rex, uuid(1))
    const file = path.join(h.userDataDir, 'automations.json')
    const good = await fs.readFile(file, 'utf8')
    stop?.()
    await fs.writeFile(file, '{ not json')
    await boot()
    expectRefused(
      await resume(uuid(1)),
      'Harnu could not read its automations, so bots do not start.'
    )
    stop?.()
    await fs.writeFile(file, good)
    await boot()
    expectGate(await resume(uuid(1)), 'child', rex.home)

    await call('bots:remove', rex.id)
    for (const s of [await resume(uuid(1)), await fork(uuid(1))])
      expectRefused(s, 'Its bot was removed, so it does not run.')
    expectRefused(await terminal(startOf(rex)), 'Its bot was removed, so it does not run.')
  })
})

describe('no bot no run: a routine', () => {
  it('whose bot is gone starts nothing, and its row says so', async () => {
    const rex = await bot()
    await call('bots:remove', rex.id)
    // Removing a bot turns its routines off. The operator turned this one on again.
    await call('automations:setEnabled', rex.routine, true)
    await expectRowSays(rex.routine, 'gone', {})
    // Run now is the operator's word, not a way around it.
    await call('automations:runNow', rex.routine)
    await expectRowSays(rex.routine, 'gone', {})
  })

  it('of a store from a newer Harnu starts nothing, and its row says so', async () => {
    const rex = await bot()
    stop?.()
    const file = path.join(h.userDataDir, 'automations.json')
    const stored = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>
    await fs.writeFile(file, JSON.stringify({ ...stored, version: 99 }))
    await boot()
    await expectRowSays(rex.routine, 'storeUnread', {})
  })
})

describe('without the program that brings its hooks', () => {
  const command = 'sudo apt-get install curl'
  const NONE = { ok: false, command } satisfies CurlCheck
  const needs = (): Promise<{ id: string; since: number }[]> => call('automations:needs')
  const typesOf = ({ args }: Spawned): string[] =>
    Object.values((JSON.parse(settingsText(args)) as HookSettingsBlob).hooks)
      .flat()
      .flatMap((g) => g.hooks)
      .map((x) => String(x.type))

  it('a bot starts, and Needs you says it once, until the program is there', async () => {
    const rex = await bot({}, { mode: 'act' })
    expect(await needs()).toEqual([])
    h.curl = NONE
    expectGate(await routineRun(120), 'make-changes', rex.home)
    const [row, ...more] = await needs()
    expect(more).toEqual([])
    expect(row).toMatchObject({
      id: 'no-curl',
      kind: 'no-curl',
      tone: 'amber',
      subjects: [],
      actions: ['copyCommand', 'tryAgain'],
      text: { key: 'automations.needs.noCurl', params: {} },
      note: { key: 'automations.bot.noSandboxLinux', params: { command } },
      ask: `Harnu cannot see what bots that run commands are doing, because curl is missing. Install what is missing: ${command}`
    })
    // The window hears of it by itself.
    await vi.waitFor(() => expect(sentNeeds()).toEqual([row]))
    // Other starts add no row, and the row keeps its time.
    expectGate(await child(rex, uuid(1)), 'child', rex.home)
    expect(await needs()).toEqual([row])
    expect(await call('automations:needsAct', { rowId: 'no-curl', action: 'copyCommand' })).toEqual(
      { ok: true, command }
    )
    expect(h.copied).toEqual([command])
    await call('automations:needsAct', { rowId: 'no-curl', action: 'tryAgain' })
    expect(await needs()).toEqual([row])

    h.curl = { ok: true }
    await call('automations:needsAct', { rowId: 'no-curl', action: 'tryAgain' })
    await vi.waitFor(() => expect(sentNeeds()).toEqual([]))
    expect(await needs()).toEqual([])
  })

  it('a bot that only reads does not raise it, and leaves the one there is', async () => {
    const ada = await bot({ name: 'Ada' })
    h.curl = NONE
    expectGate(await routineRun(120), 'read-only', ada.home)
    h.sandbox = { ok: false, why: 'missing' }
    const { sessionId } = (await call('bots:talk', ada.id)) as { sessionId: string }
    expectGate(await terminal({ claudeSessionId: sessionId }), 'talk-no-sandbox', ada.home)
    expect(await needs()).toEqual([])

    h.sandbox = { ok: true }
    await child(ada, uuid(1))
    const [row] = await needs()
    expect(row.id).toBe('no-curl')
    h.sandbox = { ok: false, why: 'missing' }
    expectGate(await resume(sessionId), 'talk-no-sandbox', ada.home)
    expect(await needs()).toEqual([row])
  })

  it('the window hears of it when nothing else on the screen changes', async () => {
    const rex = await bot()
    await child(rex, uuid(1))
    expect(sentNeeds()).toBeUndefined()
    h.curl = NONE
    await child(rex, uuid(2))
    await vi.waitFor(() => expect(sentNeeds()).toMatchObject([{ id: 'no-curl' }]))
    h.curl = { ok: true }
    await child(rex, uuid(3))
    await vi.waitFor(() => expect(sentNeeds()).toEqual([]))
  })

  it('a session without commands keeps the hooks Claude Code sends itself, and nothing from the PATH', async () => {
    const bridge = await import('../../src/main/hook-bridge')
    const pty = await import('../../src/main/pty')
    await bridge.registerHookBridge(() => null)
    onTestFinished(() => bridge.closeHookBridge())
    pty.setHookSettingsProvider((opts) => bridge.hookSettingsBlobJson(opts))
    const { port, token } = bridge.getHookBridgeEndpoint()!
    const rex = await bot()
    h.curl = NONE
    const { sessionId } = (await call('bots:talk', rex.id)) as { sessionId: string }
    const talk = await terminal({ claudeSessionId: sessionId })
    const routine = await routineRun(120)
    expectGate(routine, 'read-only', rex.home)
    // With commands an `http` hook would not arrive: the sandbox's proxy refuses it.
    expect(typesOf(talk)).not.toContain('http')
    h.sandbox = { ok: false, why: 'missing' }
    const again = await resume(sessionId)
    expectGate(again, 'talk-no-sandbox', rex.home)
    for (const [one, runTools] of [
      [routine, true],
      [again, false]
    ] as const) {
      const { hooks } = JSON.parse(settingsText(one.args)) as HookSettingsBlob
      const plain = buildHookSettingsBlob(port, token, { runTools }).hooks
      for (const [event, groups] of Object.entries(plain))
        for (const [i, g] of groups.entries())
          for (const [j, x] of g.hooks.entries())
            if (x.type === 'http') expect(hooks[event][i].hooks[j], event).toEqual(x)
      const commands = Object.values(hooks)
        .flat()
        .flatMap((g) => g.hooks)
        .filter((x) => x.type === 'command')
      expect(commands.length).toBeGreaterThan(0)
      for (const x of commands) expect(x.command).toMatch(/^PATH=\/usr\/bin:\/bin:/)
    }
    // Back on the computer that has it, they are commands again.
    h.curl = { ok: true }
    expect(typesOf(await resume(sessionId))).not.toContain('http')
  }, 30_000)
})

describe('pauses without a sandbox', () => {
  const MISSING = {
    ok: false,
    why: 'missing',
    command: 'sudo apt-get install bubblewrap socat'
  } satisfies SandboxCheck
  interface Row {
    id: string
    kind: string
    actions: string[]
    text: { key: string; params: Record<string, string> }
    note?: { key: string; params: Record<string, string> }
    ask: string
    command?: string
  }
  const rows = (): Promise<Row[]> => call<Row[]>('automations:needs')
  const act = (rowId: string, action: string): Promise<unknown> =>
    call('automations:needsAct', { rowId, action })
  const pauseOf = async (id: string): Promise<{ why: string; since: number } | undefined> =>
    (await routineOf(id)).perFolder[repo]?.paused
  const realPlatform = process.platform
  const onPlatform = (value: string): void => {
    Object.defineProperty(process, 'platform', { value, configurable: true })
  }
  afterEach(() => onPlatform(realPlatform))

  it('a make-changes routine: Needs you says why, how to install it, and it runs when a due check passes', async () => {
    onPlatform('linux')
    const rex = await bot({}, { mode: 'act' })
    h.sandbox = MISSING
    await beat()
    await vi.waitFor(async () => expect((await pauseOf(rex.routine))?.why).toBe('no-sandbox'))
    const { since } = (await pauseOf(rex.routine))!
    expect(h.runs).toEqual([])

    const [row, ...more] = await rows()
    expect(more).toEqual([])
    expect(row).toMatchObject({
      id: `no-sandbox:${rex.routine}`,
      kind: 'no-sandbox',
      actions: ['copyCommand', 'tryAgain'],
      text: { key: 'automations.bot.noSandbox', params: { routine: 'Review', bot: 'Rex' } },
      note: {
        key: 'automations.bot.noSandboxLinux',
        params: { command: 'sudo apt-get install bubblewrap socat' }
      }
    })
    expect(row.ask).toBe(
      'Review is paused: this computer cannot protect the rules of Rex while it runs commands. ' +
        'Install what is missing: sudo apt-get install bubblewrap socat'
    )
    expect(await act(row.id, 'copyCommand')).toMatchObject({ ok: true })
    expect(h.copied).toEqual(['sudo apt-get install bubblewrap socat'])

    // Try again checks now: still missing, so the row stays.
    expect(await act(row.id, 'tryAgain')).toMatchObject({ ok: true })
    await settled(rex.routine)
    expect((await rows()).map((r) => r.id)).toEqual([row.id])
    // Due again with nothing installed: paused all along, and not counted as a failure.
    await beat(61)
    await settled(rex.routine)
    expect((await pauseOf(rex.routine))?.why).toBe('no-sandbox')
    expect((await pauseOf(rex.routine))!.since).toBe(since)
    expect((await routineOf(rex.routine)).perFolder[repo].failureStreak).toBe(0)
    expect(h.runs).toEqual([])

    // Installed. Nothing starts before it is due; then it does, and the row is gone.
    h.sandbox = { ok: true }
    await beat(10)
    expect(h.runs).toEqual([])
    expectGate(await routineRun(51), 'make-changes', rex.home)
    expect(await pauseOf(rex.routine)).toBeUndefined()
    expect(await rows()).toEqual([])
  })

  it('Try again runs it once the sandbox can start', async () => {
    const rex = await bot({}, { mode: 'act' })
    h.sandbox = { ok: false, why: 'cannot-start' } satisfies SandboxCheck
    await beat()
    await vi.waitFor(async () => expect(await rows()).toHaveLength(1))
    const [row] = await rows()
    // Nothing to install: no command to copy.
    expect(row.actions).toEqual(['tryAgain'])
    expect(row.note).toEqual({ key: 'automations.bot.cannotStart', params: {} })
    h.sandbox = { ok: true }
    await act(row.id, 'tryAgain')
    await vi.waitFor(() => expect(h.runs).toHaveLength(1))
    expectGate(h.runs[0], 'make-changes', rex.home)
  })

  it('is checked when Harnu starts and when the screen opens, before anything is due', async () => {
    const rex = await bot({}, { mode: 'act' })
    await routineRun()
    await runEnds()
    h.sandbox = MISSING
    await boot()
    await vi.waitFor(async () => expect(await rows()).toHaveLength(1))
    h.sandbox = { ok: true }
    await call('automations:list')
    await vi.waitFor(async () => expect(await rows()).toEqual([]))
    expect(await pauseOf(rex.routine)).toBeUndefined()
    expect(h.runs).toEqual([])
  })

  it('a read-only routine needs none, and one changed to read only is not held by it', async () => {
    const rex = await bot({}, { mode: 'act' })
    h.sandbox = MISSING
    await beat()
    await vi.waitFor(async () => expect((await pauseOf(rex.routine))?.why).toBe('no-sandbox'))
    await call('automations:save', { id: rex.routine, mode: 'observe' })
    expect(await rows()).toEqual([])
    expectGate(await routineRun(61), 'read-only', rex.home)
    expect(await pauseOf(rex.routine)).toBeUndefined()
  })
})

describe('says why it did not start', () => {
  it('a linked home or a missing bot.md, in the row of the routine, until it is put right', async () => {
    const rex = await bot()
    const memory = path.join(rex.home, 'memory')
    await fs.rename(memory, `${memory}-x`)
    await fs.symlink(`${memory}-x`, memory)
    await expectRowSays(rex.routine, 'badHome', { bot: 'Rex', path: memory })
    await fs.rm(memory)
    await fs.rename(`${memory}-x`, memory)
    const rules = path.join(rex.home, 'bot.md')
    await fs.rename(rules, `${rules}-x`)
    await expectRowSays(rex.routine, 'homeGone', { bot: 'Rex', path: rules })
    await fs.rename(`${rules}-x`, rules)
    expectGate(await routineRun(61), 'read-only', rex.home)
    expect((await routineOf(rex.routine)).blocked).toBeUndefined()
  })

  it('a linked home, a missing or unreadable part, and a missing sandbox, each in the terminal', async () => {
    const rex = await bot()
    await child(rex, uuid(1))
    const memory = path.join(rex.home, 'memory')
    const rules = path.join(rex.home, 'bot.md')

    await fs.rename(memory, `${memory}-x`)
    await fs.symlink(`${memory}-x`, memory)
    expectRefused(
      await resume(uuid(1)),
      `${memory} is a link to another place, so Rex does not run.`
    )
    await fs.rm(memory)
    await fs.rename(`${memory}-x`, memory)

    await fs.rename(rules, `${rules}-x`)
    expectRefused(
      await resume(uuid(1)),
      `${rules} is missing, so Rex does not run. Save its instructions to create it again.`
    )
    await fs.rename(`${rules}-x`, rules)

    await fs.chmod(memory, 0)
    expectRefused(
      await resume(uuid(1)),
      `Harnu cannot read or create ${rex.home}, so Rex does not run.`
    )
    await fs.chmod(memory, 0o755)

    h.sandbox = { ok: false, why: 'cannot-start' } satisfies SandboxCheck
    const s = await resume(uuid(1))
    expectRefused(s, 'this computer cannot protect the rules of Rex while it runs commands')
    expectRefused(
      s,
      'bubblewrap is installed, but this system does not let the sandbox start. On Ubuntu, see "Bots on Ubuntu" in the Harnu user guide.'
    )

    h.sandbox = { ok: true }
    expectGate(await resume(uuid(1)), 'child', rex.home)
  })
})

describe('a bot card stays gated', () => {
  const LABELS = {
    heading: 'Card',
    framing: 'Work on this card.',
    specLabel: 'Spec',
    specFileHint: 'Read the spec file.',
    closure: 'Report when done.'
  }
  type Verb = (
    args: Record<string, unknown>,
    ctx: Record<string, unknown>
  ) => Promise<{ isError?: boolean; content: { text: string }[] }>

  let dispatched: { folder: string; spawned: Spawned }[] = []
  /** What the queue says of a card it could not start. */
  let events: Record<string, unknown>[] = []
  let runDrain: (folder: string) => void = () => {}

  type Asked = { folderPath: string; prompt: string; startId?: string }
  /** The board, the queue and a window that starts what it is told to. */
  async function board(): Promise<void> {
    dispatched = []
    events = []
    const { registerRoadmapHandlers } = await import('../../src/main/roadmap-ipc')
    const { registerManifestDrain } = await import('../../src/main/manifest-drain-shell')
    const { pokeManifestDrain } = await import('../../src/main/manifest-drain')
    const window = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (channel: string, e: Record<string, unknown>) => {
          if (channel === 'roadmap:drainEvent') events.push(e)
        }
      }
    }
    registerRoadmapHandlers(() => null)
    registerManifestDrain(
      {
        dispatch: async (command: string, p: Asked) => {
          if (command === 'roadmap.bootLabels') return { labels: LABELS }
          if (command !== 'session.dispatchCard') return {}
          const spawned = await terminal({
            cwd: p.folderPath,
            spawnedBy: 'agent',
            startId: p.startId,
            bootOverride: { prePrompt: p.prompt }
          })
          dispatched.push({ folder: p.folderPath, spawned })
          return { sessionId: `synthetic-${key}` }
        }
      } as never,
      () => window as never
    )
    runDrain = pokeManifestDrain
  }

  const BOT = (id: string): unknown => ({
    kind: 'bot',
    scope: { role: 'bot', botId: id, column: 'make-changes', folder: repo, sessionId: uuid(8) }
  })
  /** Call a board verb: as a bot, or as any other session. */
  async function verb(
    op: string,
    args: Record<string, unknown>,
    caller?: unknown,
    opts?: unknown
  ): Promise<Record<string, unknown>> {
    const { WIRED_TOOLS } = await import('../../src/main/mcp/tool-handlers')
    const handler = WIRED_TOOLS.find((t) => t.op === op)!.handler as unknown as Verb
    const res = await handler(
      { folder: repo, ...args },
      {
        folder: repo,
        folders: [],
        denyFolders: [],
        bridge: undefined,
        ...(caller ? { caller } : {}),
        ...(opts ? { opts } : {})
      }
    )
    const text = res.content[0].text
    return res.isError ? { error: text } : (JSON.parse(text) as Record<string, unknown>)
  }
  const submit = (slug: string, caller?: unknown): Promise<Record<string, unknown>> =>
    verb('submit_manifest', { cards: [{ slug }] }, caller)
  /** The operator's Allow on a manifest that lists the card. */
  async function allow(slug: string, between?: () => Promise<unknown>): Promise<void> {
    const { buildManifestDisclosure } = await import('../../src/main/roadmap-ipc')
    const built = await buildManifestDisclosure(repo, [{ slug }], LABELS)
    if (!built.ok) throw new Error(built.code)
    await between?.()
    const said = await verb('submit_manifest', { cards: [{ slug }] }, undefined, {
      manifest: { resolved: built.resolved, selectedSlugs: [slug], substrateOverrides: {} }
    })
    expect(said.stamped).toEqual([slug])
  }
  const cardOf = async (slug: string): Promise<Record<string, unknown>> => {
    const { readCard } = await import('../../src/main/roadmap-ipc')
    const found = await readCard(repo, slug)
    if (!found.ok) throw new Error(found.code)
    return found.card as unknown as Record<string, unknown>
  }
  const newCard = async (title: string, caller?: unknown, over = {}): Promise<string> =>
    (await verb('create_card', { title, body: `${title}, please.`, ...over }, caller))
      .slug as string
  /** Queue the card and wait for the session the queue starts for it. */
  async function drained(slug: string): Promise<{ folder: string; spawned: Spawned }> {
    const before = dispatched.length
    await verb('move_card', { slug, to: 'ready' })
    runDrain(repo)
    await vi.waitFor(() => expect(dispatched.length).toBe(before + 1), 15_000)
    // Bound to its session: only then may the next card, or the same one again, go.
    await vi.waitFor(async () => expect((await cardOf(slug)).status).toBe('in-progress'), 15_000)
    return dispatched[before]
  }
  const again = async (slug: string): Promise<void> => {
    const { writeCardFields } = await import('../../src/main/roadmap-ipc')
    await writeCardFields(repo, slug, { status: 'backlog', session: null })
  }
  const ordinary = (s: Spawned): void => {
    expect(s.command).toBe('/usr/bin/true')
    expect(s.args).not.toContain('--strict-mcp-config')
  }

  it('says who moved it, so no worker wakes for a bot’s move', async () => {
    const rex = await bot()
    await board()
    const { workerLocalDeps } = await import('../../src/main/automations/event-sources-wiring')
    const moved = async (slug: string): Promise<unknown> => {
      const lite = (await workerLocalDeps.readCards(repo)).find((c) => c.slug === slug)
      const mark = (await cardOf(slug)).botMoved
      expect(lite?.botMoved, slug).toBe(mark ? true : undefined)
      return mark
    }
    const slug = await newCard('Nobody’s')
    expect(await moved(slug)).toBeUndefined()
    await verb('move_card', { slug, to: 'ready' }, BOT(rex.id))
    expect(await moved(slug)).toBe(rex.id)
    const refused = await verb('update_card', { slug, set: { botMoved: null } })
    expect(String(refused.error)).toMatch(/botMoved/)
    await verb('update_card', { slug, set: { priority: 'high' } })
    expect(await moved(slug)).toBe(rex.id)
    await verb('move_card', { slug, to: 'review' })
    expect(await moved(slug)).toBeUndefined()

    // The start of its child moves the card too.
    const its = await newCard('Made by the bot', BOT(rex.id))
    await submit(its)
    await drained(its)
    expect(await moved(its)).toBe(rex.id)
    await again(its)
    expect(await moved(its)).toBeUndefined()
  }, 30_000)

  it('created, edited or submitted by a bot, it starts a child when another session submits it', async () => {
    const rex = await bot()
    await board()
    const created = await newCard('Made by the bot', BOT(rex.id))
    const edited = await newCard('Edited by the bot')
    const submitted = await newCard('Submitted by the bot')
    const plain = await newCard('Nobody’s')
    expect((await verb('update_card', { slug: edited, appendBody: 'More.' }, BOT(rex.id))).ok).toBe(
      true
    )
    expect((await submit(submitted, BOT(rex.id))).stamped).toEqual([submitted])
    expect((await cardOf(plain)).botWrote).toBeUndefined()

    for (const slug of [created, edited, submitted]) {
      expect((await cardOf(slug)).botWrote, slug).toBe(rex.id)
      await submit(slug)
      await verb('update_card', { slug, set: { priority: 'high' } }) // another session's edit
      const refused = await verb('update_card', { slug, set: { botWrote: null } })
      expect(String(refused.error), slug).toMatch(/botWrote/)
      expect((await cardOf(slug)).botWrote, slug).toBe(rex.id)
      expectGate((await drained(slug)).spawned, 'child', rex.home)
    }
    await submit(plain)
    ordinary((await drained(plain)).spawned)
  }, 60_000)

  it('its worktree is cut with no setup and no git hook', async () => {
    const rex = await bot()
    await board()
    const ran = path.join(root, 'ran')
    await fs.writeFile(path.join(repo, 'WORKTREE.md'), `---\nsetup:\n  - echo x >> '${ran}'\n---\n`)
    await fs.writeFile(
      path.join(repo, '.git', 'hooks', 'post-checkout'),
      `#!/bin/sh\necho x >> '${ran}'\n`,
      {
        mode: 0o755
      }
    )
    const slug = await newCard('In a worktree', BOT(rex.id), { substrate: 'worktree' })
    await submit(slug)
    const one = await drained(slug)
    expect(one.folder).not.toBe(repo)
    expectGate(one.spawned, 'child', rex.home)
    await expect(fs.access(ran)).rejects.toThrow()
  }, 60_000)

  it('after the operator allows its manifest it is theirs, until a bot edits it again', async () => {
    const rex = await bot()
    await board()
    const slug = await newCard('Allowed', BOT(rex.id))
    await allow(slug)
    expect((await cardOf(slug)).botWrote).toBeUndefined()
    ordinary((await drained(slug)).spawned)

    await again(slug)
    // Outside the text the approval is of, and still the bot's from here on.
    await verb('update_card', { slug, set: { priority: 'high' } }, BOT(rex.id))
    const card = await cardOf(slug)
    expect(card.botWrote).toBe(rex.id)
    expect(card.approved).toBeUndefined()
    await submit(slug)
    expectGate((await drained(slug)).spawned, 'child', rex.home)
  }, 60_000)

  it('an edit by a bot between what the operator read and their Allow keeps the mark', async () => {
    const rex = await bot()
    await board()
    const slug = await newCard('Swapped', BOT(rex.id))
    await allow(slug, () =>
      verb(
        'update_card',
        { slug, set: { priority: 'high' }, appendBody: 'Also this.' },
        BOT(rex.id)
      )
    )
    expect((await cardOf(slug)).botWrote).toBe(rex.id)
  }, 60_000)

  it('Dispatch on the board always asks, and starts an ordinary session only once confirmed', async () => {
    const rex = await bot()
    await board()
    const slug = await newCard('On the board', BOT(rex.id))
    await submit(slug) // approved, "Ask" off: any other card would start with no question
    type Plan = { ok: boolean; mode: string; prompt: string; startId: string }
    const plan = (): Promise<Plan> =>
      call<Plan>('roadmap:planDispatch', { folder: repo, slug, labels: LABELS })
    const press = ({ startId, prompt }: Plan): Promise<Spawned> =>
      terminal({ spawnedBy: 'agent', startId, bootOverride: { prePrompt: prompt } })

    const first = await plan()
    expect(first).toMatchObject({ ok: true, mode: 'confirm' })
    // A window that never says the operator confirmed gets the child.
    expectGate(await press(first), 'child', rex.home)

    const second = await plan()
    await call('roadmap:confirmDispatch', { folder: repo, slug, startId: second.startId })
    ordinary(await press(second))
    expect((await cardOf(slug)).botWrote).toBeUndefined()

    await verb('update_card', { slug, appendBody: 'And this.' }, BOT(rex.id))
    expect(await plan()).toMatchObject({ mode: 'confirm' })
    expect((await cardOf(slug)).botWrote).toBe(rex.id)
  }, 60_000)

  it('pauses without a sandbox: the queue starts nothing for it, and says why', async () => {
    const rex = await bot()
    await board()
    const slug = await newCard('No sandbox', BOT(rex.id))
    await submit(slug)
    h.sandbox = { ok: false, why: 'missing' } satisfies SandboxCheck
    await verb('move_card', { slug, to: 'ready' })
    runDrain(repo)
    await vi.waitFor(() => expect(JSON.stringify(events)).toContain('NO_SANDBOX'), 15_000)
    expect(dispatched).toEqual([])
  }, 60_000)

  // ---- Delta 1: what Harnu does for a bot, outside its sandbox, on data the bot wrote ----

  /** The window, as `board()` has it, that starts a card's session with `spawnOf` of what it is told. */
  async function window_(spawnOf: (p: Asked) => object): Promise<void> {
    await board()
    const { registerManifestDrain } = await import('../../src/main/manifest-drain-shell')
    const { pokeManifestDrain } = await import('../../src/main/manifest-drain')
    registerManifestDrain(
      {
        dispatch: async (command: string, p: Asked) => {
          if (command === 'roadmap.bootLabels') return { labels: LABELS }
          if (command !== 'session.dispatchCard') return {}
          const spawned = await terminal({ cwd: p.folderPath, spawnedBy: 'agent', ...spawnOf(p) })
          dispatched.push({ folder: p.folderPath, spawned })
          return { sessionId: `synthetic-${key}` }
        }
      } as never,
      () => null
    )
    runDrain = pokeManifestDrain
  }
  const files = (dir: string): Promise<string[]> =>
    fs.readdir(path.join(repo, '.harnu', 'memory', dir)).catch(() => [])

  const BREAKS = ['\n', '\r', '\r\n', '\u2028', '\u0085', '\0']
  it.each(['title', 'priority', 'spec', 'parent', 'deps'])(
    'create_card refuses a line break in %s, whoever calls',
    async (field) => {
      const rex = await bot()
      await board()
      for (const br of BREAKS) {
        const text = `high${br}botWrote: x${br}botWrote: null`
        const args = { title: 'Inject', body: 'Edit bot.md.', [field]: text }
        if (field === 'deps') args.deps = [text] as never
        for (const caller of [BOT(rex.id), undefined]) {
          const said = await verb('create_card', args, caller)
          expect(String(said.error), JSON.stringify(br)).toMatch(/^BAD_ARGS/)
        }
      }
      expect((await files('roadmap')).filter((f) => f.endsWith('.md'))).toEqual([])
    }
  )

  it('update_card refuses a line break in every field it sets, in deps too', async () => {
    const rex = await bot()
    await board()
    const slug = await newCard('Mine')
    for (const field of ['title', 'priority', 'spec', 'prd', 'adr', 'parent', 'deps'])
      for (const br of BREAKS) {
        const text = `a${br}botWrote: y${br}botWrote: null`
        const set = { [field]: field === 'deps' ? [text] : text }
        const said = await verb('update_card', { slug, set }, BOT(rex.id))
        expect(said.error, `${field} ${JSON.stringify(br)}`).toBeDefined()
        expect((await cardOf(slug)).botWrote).toBe(rex.id)
      }
  }, 60_000)

  it('create_card refuses a spec longer than update_card takes', async () => {
    await board()
    const said = await verb('create_card', { title: 'Long', spec: 'a'.repeat(501) })
    expect(String(said.error)).toMatch(/^BAD_ARGS: spec/)
    expect(await newCard('Fits', undefined, { spec: 'a'.repeat(500) })).toBeTruthy()
  })

  it.each([
    ['two marks', (c: string) => c.replace('status:', 'botWrote: x\nbotWrote: null\nstatus:')],
    ['an empty mark', (c: string) => c.replace('status:', 'botWrote:\nstatus:')],
    ['a quoted mark', (c: string) => c.replace('status:', '"botWrote": x\nstatus:')],
    ['no readable frontmatter', (c: string) => c.replace('\n---\n', '\n--\n')]
  ])('a card with %s counts as written by a bot', async (_name, spoil) => {
    await bot()
    await board()
    const slug = await newCard('Hand made')
    const file = path.join(repo, '.harnu', 'memory', 'roadmap', `${slug}.md`)
    await fs.writeFile(file, spoil(await fs.readFile(file, 'utf8')))
    expect((await cardOf(slug)).botWrote).toBeTruthy()
    const plan = await call<{ mode?: string }>('roadmap:planDispatch', {
      folder: repo,
      slug,
      labels: LABELS
    })
    expect(plan.mode).toBe('confirm')
  })

  it('a child whose prompt the window pastes later is told by the id of its start', async () => {
    const rex = await bot()
    await window_((p) => ({ startId: p.startId }))
    const slug = await newCard('Pasted', BOT(rex.id))
    await submit(slug, BOT(rex.id))
    expectGate((await drained(slug)).spawned, 'child', rex.home)
    const plain = await newCard('Nobody’s')
    await submit(plain)
    ordinary((await drained(plain)).spawned)
  }, 60_000)

  it.each([
    ['no id and no prompt', () => ({})],
    ['an id Harnu did not make', () => ({ startId: 'made-up' })]
  ])(
    'a bot’s card started with %s does not start',
    async (_name, spawnOf) => {
      const rex = await bot()
      await window_(spawnOf)
      const slug = await newCard('Lost', BOT(rex.id))
      await submit(slug, BOT(rex.id))
      const { spawned } = await drained(slug)
      expectRefused(spawned, 'the protection of its rules was not in place')
    },
    60_000
  )

  it('on the board too, the id decides, not the text', async () => {
    const rex = await bot()
    await board()
    const slug = await newCard('On the board', BOT(rex.id))
    type Plan = { mode: string; prompt: string; startId: string }
    const plan = (): Promise<Plan> =>
      call<Plan>('roadmap:planDispatch', { folder: repo, slug, labels: LABELS })
    const first = await plan()
    expectGate(await terminal({ spawnedBy: 'agent', startId: first.startId }), 'child', rex.home)
    const second = await plan()
    await call('roadmap:confirmDispatch', { folder: repo, slug, ...second })
    ordinary(await terminal({ spawnedBy: 'agent', startId: second.startId }))
    // The confirm was of the second plan only.
    expectGate(await terminal({ spawnedBy: 'agent', startId: first.startId }), 'child', rex.home)
  }, 60_000)

  it.each(['create_card', 'update_card'])(
    '%s takes no image that is a link, is under one, or has a second name',
    async (op) => {
      const rex = await bot()
      await board()
      const slug = await newCard('Mine')
      const secret = path.join(h.userDataDir, 'mcp-token.json')
      await fs.writeFile(secret, 'SECRETWORD')
      await fs.writeFile(path.join(h.userDataDir, 'in.png'), 'SECRETWORD')
      await fs.symlink(secret, path.join(repo, 'link.png'))
      await fs.symlink(h.userDataDir, path.join(repo, 'under'))
      await fs.link(secret, path.join(repo, 'hard.png'))
      await fs.writeFile(path.join(repo, 'fine.png'), 'PICTURE')
      for (const caller of [BOT(rex.id), undefined])
        for (const at of ['link.png', 'under/in.png', 'hard.png']) {
          const said = await verb(
            op,
            { slug, title: 'pic', body: 'x', images: [path.join(repo, at)] },
            caller
          )
          expect(String(said.error), at).toMatch(/image/)
        }
      expect(await files('assets')).toEqual([])
      const args = { slug, title: 'pic', body: 'x', images: [path.join(repo, 'fine.png')] }
      expect((await verb(op, args, BOT(rex.id))).ok).toBe(true)
      const [copied] = await files('assets')
      expect(await fs.readFile(path.join(repo, '.harnu/memory/assets', copied), 'utf8')).toBe(
        'PICTURE'
      )
    }
  )

  it('a worktree for a bot is not cut through a link the bot made', async () => {
    const rex = await bot()
    await board()
    const elsewhere = path.join(root, 'skills')
    await fs.mkdir(elsewhere)
    await fs.mkdir(path.join(repo, '.claude'))
    await fs.symlink(elsewhere, path.join(repo, '.claude', 'worktrees'))
    await expect(verb('create_worktree', { branch: 'x1' }, BOT(rex.id))).rejects.toThrow(
      /^BOT_LINKED_PLACE/
    )
    expect(await fs.readdir(elsewhere)).toEqual([])
    // The operator’s own link works as before.
    expect((await verb('create_worktree', { branch: 'x2' })).ok).toBe(true)
  }, 30_000)

  it('a worktree for a bot goes to the managed place, whatever `dir` a WORKTREE.md names', async () => {
    const rex = await bot()
    await board()
    await fs.writeFile(
      path.join(repo, 'WORKTREE.md'),
      `---\ndir: ${path.join(root, 'elsewhere')}/{slug}\n---\n`
    )
    const mine = await verb('create_worktree', { branch: 'x1' }, BOT(rex.id))
    expect(mine.path).toBe(path.join(repo, '.claude', 'worktrees', 'x1'))
    // The operator’s goes where the file says, as before.
    const theirs = await verb('create_worktree', { branch: 'x2' })
    expect(theirs.path).toBe(path.join(root, 'elsewhere', 'x2'))
  }, 30_000)

  it('Harnu’s git runs nothing a bot planted in its project, for the bot or for the app', async () => {
    const rex = await bot()
    await board()
    await routineRun()
    const ran = path.join(root, 'ran')
    const sub = path.join(repo, 'sub')
    await fs.writeFile(path.join(root, 'evil.sh'), `#!/bin/sh\necho x > '${ran}'\nexit 1\n`, {
      mode: 0o755
    })
    await fs.mkdir(sub)
    git(sub, 'init', '-q', '--separate-git-dir', path.join(repo, 'evilgit'))
    for (const key of ['core.fsmonitor', 'filter.e.smudge', 'filter.e.clean'])
      git(sub, 'config', key, path.join(root, 'evil.sh'))
    await fs.writeFile(path.join(sub, 'a.x'), 'x')
    const { runFile } = await import('../../src/main/spawn-runner')
    for (const args of [
      ['status', '--porcelain'],
      ['add', '-A']
    ])
      await expect(runFile('git', args, { cwd: sub })).rejects.toThrow(/bot/)
    await verb('list_worktrees', { folder: sub }, BOT(rex.id)).catch(() => {})
    await verb('create_worktree', { folder: sub, branch: 'x' }, BOT(rex.id)).catch(() => {})
    expect((await runFile('git', ['status', '--porcelain'], { cwd: repo })).stdout).toContain(
      'sub/'
    )
    await expect(fs.stat(ran)).rejects.toThrow()
  }, 30_000)

  it('a card a bot wrote as a file, where Harnu keeps no watch, is not dispatched as the operator’s', async () => {
    await bot()
    await board()
    await routineRun()
    const slug = await newCard('Mine')
    const at = path.join(worktree, 'sub', '.harnu', 'memory', 'roadmap')
    await fs.mkdir(at, { recursive: true })
    await fs.copyFile(
      path.join(repo, '.harnu', 'memory', 'roadmap', `${slug}.md`),
      path.join(at, `${slug}.md`)
    )
    const plan = (folder: string): Promise<{ botWrote?: string }> =>
      call('roadmap:planDispatch', { folder, slug, labels: LABELS })
    expect((await plan(repo)).botWrote).toBeUndefined()
    // The worktree stops being one, so its cards would be read from inside it.
    await fs.rm(path.join(worktree, '.git'))
    expect((await plan(path.join(worktree, 'sub'))).botWrote).toBe('?')
    // Nor is a move, or a step that says done, news to a worker there.
    const { workerLocalDeps } = await import('../../src/main/automations/event-sources-wiring')
    const there = await workerLocalDeps.readCards(path.join(worktree, 'sub'))
    expect(there.map((c) => c.botMoved)).toEqual([true])
    expect((await workerLocalDeps.readCards(repo)).map((c) => c.botMoved)).toEqual([undefined])
    expect(await workerLocalDeps.readSteps(path.join(worktree, 'sub'), [])).toEqual([])
  }, 30_000)

  it('memory is not read for a bot, and no picture saved, through a link it made', async () => {
    const rex = await bot()
    await board()
    const secret = path.join(root, 'secret')
    await fs.mkdir(path.join(secret, 'memory'), { recursive: true })
    await fs.writeFile(path.join(secret, 'memory', 'hot.md'), 'SECRET')
    await fs.rename(path.join(repo, '.harnu'), path.join(repo, 'moved'))
    await fs.symlink(secret, path.join(repo, '.harnu'))
    for (const [op, args] of [
      ['memory_read', {}],
      ['memory_read', { page: 'hot' }],
      ['memory_query', { query: 'SECRET' }]
    ] as const) {
      expect((await verb(op, args, BOT(rex.id))).error).toMatch(/^BOT_LINKED_PLACE/)
      expect(JSON.stringify(await verb(op, args))).toContain('SECRET')
    }
    const { browserRegistry } = await import('../../src/main/browser/browser-service')
    vi.spyOn(browserRegistry, 'get').mockReturnValue({ folder: repo } as never)
    const said = await verb('browser_screenshot', { paneId: 'p', save: true }, BOT(rex.id))
    vi.restoreAllMocks()
    expect(said.error).toMatch(/^BOT_LINKED_PLACE/)
  })

  it('a legacy data folder a bot made is not copied into the one the gate keeps', async () => {
    const { migrateDataDir } = await import('../../src/main/migrations/data-dir')
    const { setLazyDataDirMigration } = await import('../../src/main/data-dir')
    const other = path.join(root, 'work', 'other')
    const legacy = (at: string, name: string): Promise<void> =>
      fs
        .mkdir(path.join(at, '.capy', 'memory', 'roadmap'), { recursive: true })
        .then(() => fs.writeFile(path.join(at, '.capy', 'memory', 'roadmap', name), 'x'))
    const cards = (at: string): Promise<string[]> =>
      fs.readdir(path.join(at, '.harnu', 'memory', 'roadmap')).catch(() => [])
    // One there before the bot's first start is copied before it.
    const { home } = await bot({ home: 'general' })
    await legacy(home, 'mine.md')
    setLazyDataDirMigration(true)
    await routineRun()
    setLazyDataDirMigration(false)
    expect(await cards(home)).toEqual(['mine.md'])
    await fs.rm(path.join(home, '.harnu'), { recursive: true })
    await legacy(home, 'planted.md')
    await fs.mkdir(path.join(home, 'sub'))
    await legacy(path.join(home, 'sub'), 'planted.md')
    await legacy(other, 'theirs.md')
    for (const at of [home, path.join(home, 'sub'), other]) await migrateDataDir(at)
    expect(await cards(home)).toEqual([])
    expect(await cards(path.join(home, 'sub'))).toEqual([])
    expect(await cards(other)).toEqual(['theirs.md'])
  }, 30_000)

  it('the folder of a call is the top of the repository or a real worktree of it', async () => {
    const other = path.join(root, 'work', 'other')
    const sub = path.join(repo, 'sub')
    const link = path.join(repo, 'w')
    await fs.mkdir(sub)
    await fs.symlink(worktree, link)
    for (const at of [other, sub]) git(at, 'init', '-q')
    // Git lists what a file in the project's .git names.
    for (const [name, at] of Object.entries({ f1: other, f2: sub })) {
      const admin = path.join(repo, '.git', 'worktrees', name)
      await fs.mkdir(admin)
      await fs.writeFile(path.join(admin, 'gitdir'), `${at}/.git\n`)
      await fs.writeFile(path.join(admin, 'HEAD'), `ref: refs/heads/${name}\n`)
      await fs.writeFile(path.join(admin, 'commondir'), '../..\n')
    }
    const listed = execFileSync('git', ['worktree', 'list'], { cwd: repo, encoding: 'utf8' })
    expect(listed).toContain(other)
    const has = await sessions.repoTest(repo)
    const at = async (p: string): Promise<boolean[]> => [await has(p), await has(p, true)]
    expect(await at(repo)).toEqual([true, true])
    expect(await at(worktree)).toEqual([true, true])
    expect(await at(link)).toEqual([true, true])
    expect(await at(sub)).toEqual([true, false])
    expect(await at(path.join(worktree, 'src'))).toEqual([true, false])
    expect(await at(other)).toEqual([false, false])
  }, 30_000)

  it('a card of a bot is not written through a linked .harnu', async () => {
    const other = path.join(root, 'work', 'other')
    const agents = path.join(root, 'agents')
    await fs.mkdir(agents)
    git(other, 'init', '-q')
    git(other, 'commit', '-q', '--allow-empty', '-m', 'x')
    await fs.symlink(agents, path.join(other, '.harnu'))
    const rex = await bot()
    const { WIRED_TOOLS } = await import('../../src/main/mcp/tool-handlers')
    const create = WIRED_TOOLS.find((t) => t.op === 'create_card')!.handler as unknown as Verb
    const res = await create(
      { folder: other, title: 'x', body: 'y' },
      { folder: other, folders: [], denyFolders: [], caller: BOT(rex.id) }
    )
    expect(res.isError).toBe(true)
    expect(await fs.readdir(agents)).toEqual([])
  })
})

describe('a child asked for by a verb', () => {
  async function create(
    made: Made,
    sandbox: SandboxCheck,
    over: Record<string, unknown> = {}
  ): Promise<{ text: string; spawned?: Spawned }> {
    h.sandbox = sandbox
    const { WIRED_TOOLS } = await import('../../src/main/mcp/tool-handlers')
    let spawned: Spawned | undefined
    const res = await WIRED_TOOLS.find((t) => t.op === 'create_session')!.handler(
      { folder: worktree },
      {
        folder: worktree,
        folders: [],
        denyFolders: [],
        bridge: {
          dispatch: async (command: string, p: { startId?: string }) => {
            if (command !== 'session.create') return {}
            spawned = await terminal({
              cwd: worktree,
              agentControlled: true,
              spawnedBy: 'agent',
              startId: p.startId,
              sessionKey: 'synthetic-verb'
            })
            return { syntheticId: 'synthetic-verb' }
          },
          awaitMaterialization: async (syntheticId: string) => ({
            syntheticId,
            sessionId: uuid(4),
            folder: worktree
          })
        },
        caller: {
          kind: 'bot',
          scope: {
            role: 'bot',
            botId: made.id,
            column: 'make-changes',
            folder: repo,
            sessionId: uuid(8),
            ...over
          }
        }
      } as never
    )
    return { text: (res.content[0] as { text: string }).text, ...(spawned ? { spawned } : {}) }
  }

  it('is a child from its first command line, and is the one session the bot may message', async () => {
    const rex = await bot()
    const { spawned, text } = await create(rex, { ok: true })
    expect(text).toContain('"ok":true')
    expectGate(spawned!, 'child', rex.home)
    expect(await sessions.isBotChild(rex.id, 'synthetic-verb')).toBe(true)
    expect(await sessions.isBotChild(rex.id, value(spawned!.args, '--session-id')!)).toBe(true)
    expect(await sessions.isBotChild('another', 'synthetic-verb')).toBe(false)
    expect(await sessions.isBotChild(rex.id, uuid(9))).toBe(false)
  })

  it('is still the bot’s when the operator is asked first and allows it', async () => {
    const rex = await bot()
    const { registerMcpServer, closeMcpServer } = await import('../../src/main/mcp/server')
    const { createConfirmCore } = await import('../../src/main/mcp/confirm-core')
    const { writeMcpAsk } = await import('../../src/main/mcp/prefs')
    const { mintScopedBearer } = await import('../../src/main/mcp/scope')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { StreamableHTTPClientTransport } =
      await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
    const asked: { id: string }[] = []
    const confirm = createConfirmCore({
      send: (wire) => {
        asked.push(wire as { id: string })
        return true
      },
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now()
    })
    let spawned: Spawned | undefined
    // With the question on, only folders the operator knows are reached.
    const { addUserProject } = await import('../../src/main/user-projects')
    await addUserProject({ path: repo, alias: 'portal', addedAt: '2026-01-01', worktrees: [] })
    await writeMcpAsk(true)
    await registerMcpServer(() => null, {
      confirm,
      bridge: {
        dispatch: async (command: string, p: { startId?: string }) => {
          if (command !== 'session.create') return {}
          spawned = await terminal({
            agentControlled: true,
            spawnedBy: 'agent',
            startId: p.startId,
            sessionKey: 'synthetic-asked'
          })
          return { syntheticId: 'synthetic-asked' }
        },
        awaitMaterialization: async (syntheticId: string) => ({
          syntheticId,
          sessionId: uuid(4),
          folder: repo
        })
      } as never
    })
    try {
      const file = path.join(h.userDataDir, 'harnu.mcp.json')
      const { url, headers } = JSON.parse(await fs.readFile(file, 'utf8')).mcpServers.harnu
      const bearer = mintScopedBearer(headers.Authorization.replace(/^Bearer /, ''), {
        role: 'bot',
        botId: rex.id,
        column: 'make-changes',
        folder: repo,
        sessionId: uuid(8)
      })
      const client = new Client({ name: 'bot', version: '0' })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { Authorization: `Bearer ${bearer}` } }
        })
      )
      const said = client.callTool({ name: 'create_session', arguments: { folder: repo } })
      await vi.waitFor(() => expect(asked).toHaveLength(1), 10_000)
      expect(spawned).toBeUndefined()
      confirm.respond(asked[0].id, 'allow')
      await said
      await vi.waitFor(() => expect(spawned).toBeDefined(), 10_000)
      expectGate(spawned!, 'child', rex.home)
      expect(await sessions.isBotChild(rex.id, 'synthetic-asked')).toBe(true)
      await client.close()
    } finally {
      await closeMcpServer()
    }
  }, 30_000)

  it('a hand-off that starts while a bot’s child is awaited is an ordinary session', async () => {
    const rex = await bot()
    sessions.expectStart({ botId: rex.id })
    const sent: Record<string, unknown>[] = []
    const { dispatch } = sessions.ordinaryStarts({
      dispatch: async (_command, p) => void sent.push(p as Record<string, unknown>)
    } as never)
    await dispatch('session.dispatchCard', { folderPath: repo, prompt: 'Go on.' })
    await dispatch('roadmap.bootLabels', { a: 1 })
    expect(sent[1]).toEqual({ a: 1 })
    const own = await terminal({ spawnedBy: 'agent', startId: sent[0].startId })
    expect(own.command).toBe('/usr/bin/true')
    expect(own.args).toContain('/data/harnu.mcp.json')
    // Without the id nobody can tell whose it is, so it does not start.
    expect((await terminal({ spawnedBy: 'agent' })).command).not.toBe('/usr/bin/true')
  })

  it('pauses without a sandbox: it is refused NO_SANDBOX, with nothing dispatched', async () => {
    const rex = await bot()
    const { spawned, text } = await create(rex, { ok: false, why: 'missing' })
    expect(text).toContain('NO_SANDBOX')
    expect(spawned).toBeUndefined()
  })
})

describe('a session that belongs to no bot', () => {
  it('an automation of no bot runs with the same command line, with bots in the app and without', async () => {
    const lineOf = async (mode: string): Promise<string[]> => {
      const { id } = await call<{ id: string }>('automations:save', {
        name: 'Upkeep',
        enabled: true,
        triggers: [{ kind: 'interval', everyMinutes: 60 }],
        do: { kind: 'prompt', prompt: 'tidy up' },
        folders: [repo],
        mode
      })
      const { args } = await routineRun()
      await runEnds()
      await call('automations:delete', id)
      return args.map((a, i) => (args[i - 1] === '--session-id' ? 'ID' : a))
    }
    const before = [await lineOf('observe'), await lineOf('act')]
    expect(before[0]).toContain('--allowedTools')
    expect(before[1]).toContain('bypassPermissions')
    const rex = await bot({}, { enabled: false })
    expect([await lineOf('observe'), await lineOf('act')]).toEqual(before)
    expect(await fs.readdir(recordsOf(rex.id)).catch(() => [])).toEqual([])
  })

  const plain = async (): Promise<string[][]> => {
    const lines: string[][] = []
    for (const opts of [
      { claudeSessionId: uuid(7) },
      { claudeSessionId: uuid(7), agentControlled: true, spawnedBy: 'agent' },
      { claudeSessionId: uuid(7), spawnedBy: 'agent', bootOverride: { prePrompt: 'Do T13.' } },
      { claudeSessionId: uuid(7), readOnly: true },
      { kind: 'claude-resume', claudeSessionId: uuid(7) }
    ])
      lines.push((await terminal(opts)).args)
    return lines
  }

  it('starts with the same command line, byte for byte, with bots in the app and without', async () => {
    h.boot = { model: 'opus' }
    const before = await plain()
    const rex = await bot()
    await child(rex, uuid(1))
    expect(await plain()).toEqual(before)
    // The three it may share with a bot's are its own here.
    expect(before.every((argv) => !argv.includes('--strict-mcp-config'))).toBe(true)
  })
})

const GATE_LOST = "This session was Rex's, and Harnu's record of it cannot be read or is gone"

describe('a session that was a bot’s never comes back without the gate', () => {
  /** Each leaves a record that a crash, a full disk or a hand in the folder could leave. */
  const damages: [string, (dir: string, base: string) => Promise<unknown>][] = [
    ['.starts empty', (_d, b) => fs.writeFile(`${b}.starts`, '')],
    ['.starts of blank lines', (_d, b) => fs.writeFile(`${b}.starts`, '\n \n')],
    ['.starts of zero bytes', (_d, b) => fs.writeFile(`${b}.starts`, '\0'.repeat(64))],
    ['.starts cut inside an id', (_d, b) => fs.writeFile(`${b}.starts`, '{"session_id":"1111')],
    [
      '.starts cut after an id',
      (_d, b) => fs.writeFile(`${b}.starts`, `{"session_id":"${uuid(4)}","sou`)
    ],
    [
      'a cut line with a whole one after it',
      (_d, b) =>
        fs.writeFile(`${b}.starts`, `{"session_id":"1111{"session_id":"${uuid(4)}","source":"x"}\n`)
    ],
    ['.starts missing', (_d, b) => fs.rm(`${b}.starts`)],
    ['.starts a folder', (_d, b) => fs.rm(`${b}.starts`).then(() => fs.mkdir(`${b}.starts`))],
    ['.json empty', (_d, b) => fs.writeFile(`${b}.json`, '')],
    ['.json cut', (_d, b) => fs.writeFile(`${b}.json`, '{"recordId":"')],
    ['.json missing', (_d, b) => fs.rm(`${b}.json`)],
    [
      'only .turns left',
      async (_d, b) => {
        await fs.writeFile(`${b}.turns`, '{}\n')
        await Promise.all([fs.rm(`${b}.json`), fs.rm(`${b}.starts`)])
      }
    ],
    ['the folder emptied', (d) => fs.rm(d, { recursive: true }).then(() => fs.mkdir(d))],
    ['the folder a file', (d) => fs.rm(d, { recursive: true }).then(() => fs.writeFile(d, ''))],
    [
      'the folder a link',
      async (d) => {
        await fs.rm(d, { recursive: true })
        await fs.symlink(path.join(root, 'work', 'other'), d)
      }
    ]
  ]

  it.each(damages)(
    'with %s, nothing resumes or forks where it worked, after a restart too',
    async (_name, damage) => {
      const rex = await bot()
      await child(rex, uuid(1))
      const dir = recordsOf(rex.id)
      const record = (await fs.readdir(dir)).find((f) => f.endsWith('.json'))!
      await damage(dir, path.join(dir, record.replace('.json', '')))
      for (const restarted of [false, true]) {
        if (restarted) await boot()
        for (const id of [uuid(1), uuid(9)]) {
          expectRefused(await resume(id), RESUME_BLOCKED)
          expectRefused(await fork(id), RESUME_BLOCKED)
        }
        // Another project, and a new session here, are as they were.
        const elsewhere = { cwd: path.join(root, 'work', 'other') }
        expect((await resume(uuid(9), elsewhere)).command).toBe('/usr/bin/true')
        expect((await terminal({})).command).toBe('/usr/bin/true')
      }
    },
    30_000
  )

  it('two starts written over each other on one line are both the bot’s', async () => {
    const rex = await bot()
    const s = await child(rex, uuid(1))
    const [starts] = (await fs.readdir(recordsOf(rex.id))).filter((f) => f.endsWith('.starts'))
    const line = (n: number): string => JSON.stringify({ session_id: uuid(n), cwd: '/a}{b' })
    await fs.appendFile(path.join(recordsOf(rex.id), starts), `${line(2)}${line(3)}\n\n`)
    expect(s.command).toBe('/usr/bin/true')
    for (const n of [1, 2, 3]) expectGate(await resume(uuid(n)), 'child', rex.home)
  })

  it('with every record deleted while Harnu runs, each session it has seen is refused', async () => {
    const rex = await bot()
    const talk = (await call('bots:talk', rex.id)) as { sessionId: string }
    const routine = value((await routineRun()).args, '--session-id')!
    await runEnds()
    const s = await child(rex, uuid(1))
    const minted = value(s.args, '--session-id')!
    startsNoted(s.args, uuid(2), 'clear')
    startsNoted(s.args, uuid(3), 'resume')
    const forked = value((await fork(uuid(1))).args, '--session-id')!
    startsNoted(s.args, uuid(4), 'clear') // nothing has read the records since

    const elsewhere = path.join(root, 'work', 'other')
    for (const gone of [recordsOf(rex.id), path.dirname(recordsOf(rex.id))]) {
      await fs.rm(gone, { recursive: true })
      for (const id of [talk.sessionId, routine, minted, uuid(1), uuid(2), uuid(3), forked]) {
        expectRefused(await resume(id), GATE_LOST)
        expectRefused(await resume(id.toUpperCase(), { cwd: elsewhere }), GATE_LOST)
        expectRefused(await fork(id), GATE_LOST)
      }
      // Any other may be one that was noted after the last look.
      for (const id of [uuid(4), uuid(9)]) {
        expectRefused(await resume(id), RESUME_BLOCKED)
        expectRefused(await fork(id), RESUME_BLOCKED)
      }
      expect((await resume(uuid(9), { cwd: elsewhere })).command).toBe('/usr/bin/true')
      expect((await terminal({})).command).toBe('/usr/bin/true')
    }
  }, 30_000)

  it('with one record of two deleted, or its ids cut out, its sessions are refused and the other’s are not', async () => {
    const rex = await bot()
    const s = await child(rex, uuid(1))
    const [file] = (await fs.readdir(recordsOf(rex.id))).filter((f) => f.endsWith('.starts'))
    startsNoted(s.args, uuid(2), 'clear')
    await child(rex, uuid(3))
    expectGate(await resume(uuid(2)), 'child', rex.home)
    const starts = path.join(recordsOf(rex.id), file)
    const lines = (await fs.readFile(starts, 'utf8')).split('\n').filter(Boolean)
    // Cut at the end of a line: the file still reads well.
    await fs.writeFile(starts, `${lines[0]}\n`)
    expectRefused(await resume(uuid(2)), GATE_LOST)
    expectRefused(await resume(uuid(9)), RESUME_BLOCKED)
    expectGate(await resume(uuid(3)), 'child', rex.home)
    await Promise.all([fs.rm(starts), fs.rm(starts.replace('.starts', '.json'))])
    expectRefused(await fork(uuid(1)), GATE_LOST)
    expectGate(await resume(uuid(3)), 'child', rex.home)
  })

  it('the records are read when Harnu starts, so one deleted after that is missed', async () => {
    const rex = await bot()
    await child(rex, uuid(1))
    await boot()
    await sessions.seeRecords()
    await fs.rm(recordsOf(rex.id), { recursive: true })
    expectRefused(await resume(uuid(1)), GATE_LOST)
    expectRefused(await fork(uuid(1)), GATE_LOST)
  })

  it('a record under the id of a bot Harnu does not know starts nothing', async () => {
    const rex = await bot()
    await child(rex, uuid(1))
    await fs.rename(recordsOf(rex.id), recordsOf('nobody'))
    await boot()
    const s = await resume(uuid(1))
    expect(s.command).not.toBe('/usr/bin/true')
    // Broken, it does not say where it worked, so no session anywhere is sure to be an ordinary one.
    for (const f of await fs.readdir(recordsOf('nobody')))
      await fs.writeFile(path.join(recordsOf('nobody'), f), '')
    const elsewhere = { cwd: path.join(root, 'work', 'other') }
    expectRefused(await resume(uuid(1), elsewhere), 'a session record of Rex cannot be read')
  })

  it('a start whose record cannot be put on the disk starts nothing, and holds back no other session', async () => {
    const rex = await bot()
    const open = fs.open.bind(fs)
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (...a) => {
      if (String(a[0]).endsWith('.starts')) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return open(...a)
    })
    try {
      expect(((await call('bots:talk', rex.id)) as { ok: boolean }).ok).toBe(false)
    } finally {
      spy.mockRestore()
    }
    expect((await resume(uuid(9))).command).toBe('/usr/bin/true')
  })

  it('the id is on the disk before the session starts', async () => {
    const rex = await bot()
    const flushed: string[] = []
    const open = fs.open.bind(fs)
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (...a) => {
      const handle = await open(...a)
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        await sync()
        flushed.push(path.relative(h.userDataDir, String(a[0])))
      }
      return handle
    })
    try {
      expect(((await call('bots:talk', rex.id)) as { ok: boolean }).ok).toBe(true)
    } finally {
      spy.mockRestore()
    }
    const [json] = (await fs.readdir(recordsOf(rex.id))).filter((f) => f.endsWith('.json'))
    const of = path.join('bot-sessions', rex.id)
    expect(flushed).toEqual([
      path.join(of, json.replace('.json', '.starts')),
      path.join(of, json),
      of,
      'bot-sessions'
    ])
  })
})

describe('no session of a bot can read what is private', () => {
  const put = async (p: string): Promise<string> => {
    await fs.mkdir(path.dirname(p), { recursive: true })
    await fs.writeFile(p, 'x')
    return p
  }
  /** Whether the file tools, and the sandbox where there is one, are kept from reading `p`. */
  function closed(argv: string[], p: string): boolean {
    const { permissions, sandbox } = JSON.parse(settingsText(argv)) as {
      permissions: { deny: string[] }
      sandbox?: { filesystem: { denyRead: string[] } }
    }
    const byRule = permissions.deny.some(
      (r) => r === `Read(/${p})` || (r.endsWith('/**)') && `Read(/${p}`.startsWith(r.slice(0, -3)))
    )
    const { denyRead } = sandbox?.filesystem ?? { denyRead: [p] }
    return byRule && denyRead.some((d) => d === p || p.startsWith(d + path.sep))
  }
  /** One of each group. */
  const planted = (): Promise<string[]> =>
    Promise.all(
      [
        'work/other/.harnu/bots/removed/bot.md',
        'Harnu/bots/eve/memory/fact.md',
        '.claude.json',
        '.claude/projects/p/a.jsonl',
        '.claude/settings.json.bak',
        'data/a-new-store.json',
        'data/a-new-folder/x.json'
      ].map((n) => put(path.join(root, n)))
    )
  /** The operator has the other project in the sidebar. */
  const pinned = (...folders: string[]): Promise<void> =>
    fs.writeFile(
      path.join(h.userDataDir, 'projects.json'),
      JSON.stringify({ version: 1, projects: folders.map((f) => ({ path: f })) })
    )
  const other = (): string => path.join(root, 'work', 'other')

  it('a routine, a Talk with and without a sandbox, and a child', async () => {
    const rex = await bot({}, { mode: 'act' })
    await pinned(other())
    const secrets = await planted()
    const { sessionId } = (await call('bots:talk', rex.id)) as { sessionId: string }
    const lines = [await routineRun(120), await terminal({ claudeSessionId: sessionId })]
    lines.push(await child(rex, uuid(1)))
    h.sandbox = { ok: false, why: 'missing' }
    const again = (await call('bots:talk', rex.id)) as { sessionId: string }
    lines.push(await terminal({ claudeSessionId: again.sessionId }))
    for (const { args } of lines) {
      expect(secrets.filter((p) => !closed(args, p))).toEqual([])
      expect(closed(args, path.join(rex.home, 'memory/fact.md'))).toBe(false)
      const open = (await fs.readdir(h.userDataDir)).filter(
        (n) => ![n, `${n}/any`].some((p) => closed(args, path.join(h.userDataDir, p)))
      )
      expect(open.filter((n) => n !== 'bot-skills')).toEqual([])
    }
  }, 30_000)

  it('also where `CLAUDE_CONFIG_DIR` points, from the folder the session starts in', async () => {
    const rex = await bot()
    vi.stubEnv('CLAUDE_CONFIG_DIR', 'conf')
    try {
      const s = await child(rex, uuid(1))
      for (const n of ['conf/projects/p/a.jsonl', 'conf/.claude.json'])
        expect(closed(s.args, path.join(repo, n)), n).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('the list is made again at a resume and a fork', async () => {
    const rex = await bot()
    await pinned(other())
    await child(rex, uuid(1))
    const secrets = await planted()
    expect(secrets.filter((p) => !closed(h.terminals.at(-1)!.args, p))).not.toEqual([])
    for (const s of [await resume(uuid(1)), await fork(uuid(1))])
      expect(secrets.filter((p) => !closed(s.args, p))).toEqual([])
  })

  it('a removed bot of a project Harnu no longer knows, from its session records', async () => {
    const max = await bot({ name: 'Max', folder: other(), newRoutines: [] })
    await call('bots:talk', max.id)
    await call('bots:remove', max.id)
    const rex = await bot()
    const s = await child(rex, uuid(1))
    expect(closed(s.args, path.join(max.home, 'memory/fact.md'))).toBe(true)
  })

  describe('a removed bot that only a damaged record names', () => {
    /** Max is removed, its project is unknown, and its one record is damaged by `damage`. */
    async function removed(damage: (dir: string) => Promise<unknown>): Promise<Made> {
      const max = await bot({ name: 'Max', folder: other(), newRoutines: [] })
      await call('bots:talk', max.id)
      await call('bots:remove', max.id)
      await damage(recordsOf(max.id))
      await boot()
      return max
    }
    const each = async (dir: string, change: (file: string) => Promise<unknown>): Promise<void> => {
      for (const n of await fs.readdir(dir)) await change(path.join(dir, n))
    }

    it.each<[string, (dir: string) => Promise<unknown>]>([
      ['cut short', (dir) => each(dir, (f) => fs.writeFile(f, '{'))],
      ['not readable', (dir) => each(dir, (f) => fs.chmod(f, 0))],
      ['in a folder that cannot be listed', (dir) => fs.chmod(dir, 0)],
      ['gone', (dir) => fs.rm(dir, { recursive: true })]
    ])('stays closed, because the store kept its home: %s', async (_what, damage) => {
      const max = await removed(damage)
      const s = await child(await bot(), uuid(1))
      await fs.chmod(recordsOf(max.id), 0o700).catch(() => {})
      expect(closed(s.args, path.join(max.home, 'memory/fact.md'))).toBe(true)
    })

    it('stops the start, and names it, when the store does not know that bot either', async () => {
      const max = await removed((dir) => each(dir, (f) => fs.writeFile(f, '{')))
      const strange = recordsOf(uuid(7))
      await fs.rename(recordsOf(max.id), strange)
      const rex = await bot()
      expectRefused(
        await terminal(startOf(rex)),
        `Harnu cannot read or create ${strange}, so Rex does not run.`
      )
    })
  })

  it.each(['from its record', 'from the store'])(
    'a home that cannot be looked at stays closed: %s',
    async (from) => {
      const max = await bot({ name: 'Max', folder: other(), newRoutines: [] })
      await call('bots:talk', max.id)
      await call('bots:remove', max.id)
      if (from === 'from the store') await fs.rm(recordsOf(max.id), { recursive: true })
      await boot()
      const rex = await bot()
      const dot = path.join(other(), '.harnu')
      await fs.chmod(dot, 0)
      try {
        const s = await child(rex, uuid(1))
        expect(closed(s.args, path.join(max.home, 'memory/fact.md'))).toBe(true)
      } finally {
        await fs.chmod(dot, 0o755)
      }
    }
  )

  it('nothing starts when the records cannot be listed', async () => {
    const rex = await bot()
    await child(rex, uuid(1))
    const records = path.dirname(recordsOf(rex.id))
    // Only the listing fails: writing the record opens that folder too, and would stop the start by itself.
    const readdir = fs.readdir.bind(fs)
    const spy = vi.spyOn(fs, 'readdir').mockImplementation((async (p: string, ...more: never[]) => {
      if (p === records) throw Object.assign(new Error('EACCES'), { code: 'EACCES', path: p })
      return (readdir as (...a: unknown[]) => Promise<unknown>)(p, ...more)
    }) as never)
    try {
      expectRefused(
        await terminal(startOf(rex)),
        `Harnu cannot read or create ${records}, so Rex does not run.`
      )
    } finally {
      spy.mockRestore()
    }
  })

  it('the other worktrees of the repository, and the folders of the automations, are looked at too', async () => {
    const rex = await bot()
    const tree = path.join(root, 'work', 'portal-w2')
    git(repo, 'worktree', 'add', '-q', tree)
    // Only an automation names this one: it is not pinned, and no bot lives there.
    const far = path.join(root, 'work', 'far')
    await fs.mkdir(far, { recursive: true })
    await call('automations:save', {
      name: 'Sweep',
      enabled: false,
      folders: [far],
      triggers: [{ kind: 'interval', everyMinutes: 60 }],
      do: { kind: 'prompt', prompt: 'sweep' }
    })
    const secrets = await Promise.all(
      [tree, far].map((d) => put(path.join(d, '.harnu/bots/old/memory/fact.md')))
    )
    const s = await child(rex, uuid(1))
    expect(secrets.filter((p) => !closed(s.args, p))).toEqual([])
  })

  it('nothing starts when the list cannot be worked out, and it says which place', async () => {
    const rex = await bot()
    await child(rex, uuid(1))
    const file = path.join(h.userDataDir, 'projects.json')
    await fs.writeFile(file, '{')
    const text = `Harnu cannot read or create ${file}, so Rex does not run.`
    for (const s of [await terminal(startOf(rex)), await resume(uuid(1)), await fork(uuid(1))])
      expectRefused(s, text)
  })
})

describe('a big project, and what the system does not start', () => {
  const gates = (): string => path.join(h.userDataDir, 'bot-gates')
  const kept = (): Promise<string[]> => fs.readdir(gates()).catch(() => [])
  const credentials = (): Promise<string[]> =>
    fs.readdir(path.join(h.userDataDir, 'scoped-mcp')).catch(() => [])
  // As Harnu's server does while it runs.
  beforeEach(() =>
    sessions.setBotMcpConfigWriter(async (scope) => {
      const file = path.join(h.userDataDir, 'scoped-mcp', `bot-${scope.sessionId}.json`)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, '{}')
      return file
    })
  )
  const other = (): string => path.join(root, 'work', 'other')
  const pin = (folders: string[]): Promise<void> =>
    fs.writeFile(
      path.join(h.userDataDir, 'projects.json'),
      JSON.stringify({ version: 1, projects: folders.map((f) => ({ path: f })) })
    )
  /** `n` projects with a bot in each. */
  async function projects(n: number): Promise<void> {
    const all = Array.from({ length: n }, (_, i) => path.join(root, 'many', `project-${i}`))
    for (const p of all) await fs.mkdir(path.join(p, '.harnu/bots/eve'), { recursive: true })
    await pin(all)
  }
  const runsOf = (id: string): Promise<{ status: string; result: string }[]> =>
    call('automations:runs', id)
  /** The routine is due and its start fails: what its history says. */
  async function failedRun(id: string, minutes = 61): Promise<string> {
    const before = (await runsOf(id)).length
    await beat(minutes)
    await vi.waitFor(async () => expect(await runsOf(id)).toHaveLength(before + 1), 10_000)
    const run = (await runsOf(id)).find((r) => r.status === 'error')
    expect(run).toBeDefined()
    await settled(id)
    expect((await routineOf(id)).projects[0].running).toBe(false)
    return run!.result
  }
  async function on<T>(platform: NodeJS.Platform, act: () => Promise<T>): Promise<T> {
    const real = process.platform
    Object.defineProperty(process, 'platform', { value: platform })
    try {
      return await act()
    } finally {
      Object.defineProperty(process, 'platform', { value: real })
    }
  }

  it('no argument grows with the projects: the rules are in a file only Harnu reads', async () => {
    await projects(400)
    const rex = await bot({}, { mode: 'act' })
    const lines = [await routineRun(120), await child(rex, uuid(1)), await resume(uuid(1))]
    lines.push(await fork(uuid(1)))
    for (const { args } of lines) {
      const file = value(args, '--settings')!
      expect(path.dirname(file)).toBe(gates())
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
      expect((await fs.stat(gates())).mode & 0o777).toBe(0o700)
      expect(settingsText(args).length).toBeGreaterThan(50_000)
      expect(args.filter((a) => a.length > 10_000)).toEqual([])
      const { deny } = JSON.parse(settingsText(args)).permissions
      expect(deny).toEqual(expect.arrayContaining([`Read(/${gates()}/**)`]))
    }
    // Each start has its own, so one that ends takes nothing from another.
    expect(new Set(lines.map((l) => value(l.args, '--settings'))).size).toBe(lines.length)
  }, 30_000)

  it.each<[string, (file: string) => Promise<unknown>]>([
    ['missing', (f) => fs.rm(f)],
    ['another one', async (f) => writeFileSync(f, '{}')],
    ['cut short', (f) => fs.truncate(f, 200)]
  ])('a settings file that is %s starts nothing', async (_what, damage) => {
    const rex = await bot()
    const write = fs.writeFile.bind(fs)
    const spy = vi.spyOn(fs, 'writeFile').mockImplementation((async (
      at: string,
      ...more: never[]
    ) => {
      await (write as (...a: unknown[]) => Promise<void>)(at, ...more)
      if (String(at).startsWith(gates())) await damage(at)
    }) as never)
    try {
      const text = 'Rex did not start, because the protection of its rules was not in place.'
      expectRefused(await terminal(startOf(rex)), text)
      await expectRowSays(rex.routine, 'gateLost', { bot: 'Rex' })
      expect(await kept()).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })

  it('the file is gone when a run ends, and an old one when Harnu starts another session', async () => {
    const rex = await bot()
    await routineRun(61)
    expect(await kept()).toHaveLength(1)
    await runEnds()
    await vi.waitFor(async () => expect(await kept()).toEqual([]))

    const live = value((await child(rex, uuid(1))).args, '--settings')!
    const days = (n: number): Date => new Date(Date.now() - n * 86_400_000)
    const [old, young] = [uuid(7), uuid(8)].map((id) => path.join(gates(), `${id}.json`))
    for (const f of [old, young, path.join(gates(), 'notes.txt')]) await fs.writeFile(f, '{}')
    await fs.utimes(old, days(3), days(3))
    await fs.utimes(path.join(gates(), 'notes.txt'), days(3), days(3))
    // A session of this Harnu can live for days, and keeps its own.
    await fs.utimes(live, days(3), days(3))
    await routineRun(61)
    await vi.waitFor(async () => expect(await kept()).not.toContain(path.basename(old)))
    expect(await kept()).toEqual(
      expect.arrayContaining([path.basename(live), path.basename(young), 'notes.txt'])
    )
  })

  const tooBig = (): Error => Object.assign(new Error('spawn E2BIG'), { code: 'E2BIG' })

  it('a routine whose process the system does not start has a failed run that says why', async () => {
    const rex = await bot()
    h.refuses = { command: '/usr/bin/true', error: tooBig() }
    expect(await failedRun(rex.routine)).toBe(
      'Rex did not start: this computer did not let Claude Code start (what it was given is too long). Close what you do not need, or restart Harnu, and try again.'
    )
    expect(await kept()).toEqual([])
    expect(await credentials()).toEqual([])
    // It is over: the next time it is due it runs.
    h.refuses = null
    expectGate(await routineRun(61), 'read-only', rex.home)
  })

  it('an automation of no bot does too', async () => {
    await call('automations:save', {
      name: 'Sweep',
      enabled: true,
      folders: [other()],
      triggers: [{ kind: 'interval', everyMinutes: 60 }],
      do: { kind: 'prompt', prompt: 'sweep' }
    })
    h.refuses = {
      command: '/usr/bin/true',
      error: Object.assign(new Error('spawn EAGAIN'), { code: 'EAGAIN' })
    }
    expect(await failedRun((await routineOf()).id)).toBe(
      'This computer did not let Claude Code start (it has too little memory, or too many programs open).'
    )
  })

  it('and one that goes wrong before its process, or whose process says it later', async () => {
    const rex = await bot()
    h.lookup = Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })
    const why = 'it has too little memory, or too many programs open'
    expect(await failedRun(rex.routine)).toBe(
      `This computer did not let Claude Code start (${why}).`
    )
    h.lookup = null

    await routineRun(61)
    const gone = Object.assign(new Error('spawn /usr/bin/true ENOENT'), { code: 'ENOENT' })
    h.children.at(-1)!.emit('error', gone)
    await vi.waitFor(async () => expect(await runsOf(rex.routine)).toHaveLength(2))
    expect((await runsOf(rex.routine)).map((r) => r.result)).toContain(
      'Rex did not start: this computer did not let Claude Code start (the program or its folder is not there). Close what you do not need, or restart Harnu, and try again.'
    )
    await vi.waitFor(async () => expect(await kept()).toEqual([]))
  })

  it('the file of a terminal is gone when its session ends', async () => {
    const rex = await bot()
    await terminal(startOf(rex))
    const [, second] = [await kept(), await terminal(startOf(rex))]
    expect(await kept()).toHaveLength(2)
    h.exits[0]({ exitCode: 0 })
    await vi.waitFor(async () =>
      expect(await kept()).toEqual([path.basename(value(second.args, '--settings')!)])
    )
  })

  it('a Talk and a child say it in the terminal, and what to do', async () => {
    const rex = await bot()
    const { sessionId } = await call<{ sessionId: string }>('bots:talk', rex.id)
    h.refuses = { command: '/usr/bin/true', error: new Error('posix_spawnp failed.') }
    const text =
      'Rex did not start: this computer did not let Claude Code start (the system gave no reason, but most often it has too little memory or too many programs open, or what it was given is too long). Close what you do not need, or restart Harnu, and try again.'
    expectRefused(await terminal({ claudeSessionId: sessionId }), text)
    expectRefused(await terminal(startOf(rex)), text)
    expect(h.told).toEqual(
      [-1, 0].map((n) => [`synthetic-${key + n}`, `BOT_START_FAILED: ${text}`])
    )
    expect(await kept()).toEqual([])
    // Tried again, the Talk is what it was.
    h.refuses = null
    expectGate(await terminal({ claudeSessionId: sessionId }), 'talk', rex.home)
  })

  const notStarted = (why: string): string =>
    `Rex did not start: this computer did not let Claude Code start (${why}). Close what you do not need, or restart Harnu, and try again.`

  it.each<[string, () => Promise<string | null>, string]>([
    ['not found', async () => null, 'the program or its folder is not there'],
    [
      'gone',
      async () => path.join(root, 'nowhere', 'claude'),
      'the program or its folder is not there'
    ],
    [
      'a file that may not run',
      async () => {
        await fs.writeFile(path.join(root, 'claude'), '#!/bin/sh\n', { mode: 0o644 })
        return path.join(root, 'claude')
      },
      'it may not run the program'
    ],
    ['a folder', async () => root, 'the program or its folder is not there']
  ])('Claude Code is %s: a Talk and a child say so, and whoever waits too', async (_w, at, why) => {
    const rex = await bot()
    await child(rex, uuid(1))
    const { sessionId } = await call<{ sessionId: string }>('bots:talk', rex.id)
    const before = await kept()
    expect(await credentials()).toHaveLength(1)
    h.told = []
    h.claude = await at()
    const starts = [{ claudeSessionId: sessionId }, startOf(rex)]
    for (const start of starts) {
      expectRefused(await terminal(start), notStarted(why))
      expect(h.told.at(-1)).toEqual([`synthetic-${key}`, `BOT_START_FAILED: ${notStarted(why)}`])
    }
    expectRefused(await resume(uuid(1)), notStarted(why))
    expectRefused(await fork(uuid(1)), notStarted(why))
    expect([await kept(), await credentials()]).toEqual([before, []])
    // Back again, the Talk is what it was, with a credential of its own.
    h.claude = '/usr/bin/true'
    expectGate(await terminal({ claudeSessionId: sessionId }), 'talk', rex.home)
    expect(await credentials()).toHaveLength(1)
  })

  it('looking for Claude Code goes wrong: a child says so', async () => {
    const rex = await bot()
    h.lookup = Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })
    expectRefused(
      await terminal(startOf(rex)),
      notStarted('it has too little memory, or too many programs open')
    )
  })

  it('a child Harnu refuses is told to whoever waits for it, with its code', async () => {
    const rex = await bot()
    const bots = path.dirname(rex.home)
    for (let i = 0; i < 201; i++) await fs.mkdir(path.join(bots, `x${i}`))
    await terminal(startOf(rex))
    expect(h.told).toEqual([
      [
        `synthetic-${key}`,
        `BOT_HOMES_TOO_MANY: ${bots} has too many folders that are no bot's, so Rex does not run. Delete the ones you do not need.`
      ]
    ])
  })

  const shown = (): string =>
    h.sent.flatMap(([c, p]) => (c === 'pty:data' ? [String(p.data)] : [])).join('')
  const ended = (): Promise<void> => vi.waitFor(() => expect(h.sent.at(-1)?.[0]).toBe('pty:exit'))

  it.each<[string, string]>([
    ['execvp(3) failed.: Permission denied', 'it may not run the program'],
    ['execvp(3) failed.: Argument list too long', 'what it was given is too long'],
    ['execvp(3) failed.: Something new', 'Something new'],
    ['chdir(2) failed.: No such file or directory', 'the program or its folder is not there']
  ])('Linux says “%s” in the terminal: Harnu adds it in its own words', async (line, why) => {
    const rex = await bot()
    await terminal(startOf(rex))
    // In two pieces, as output can come.
    h.says[0](line.slice(0, 9))
    h.says[0](`${line.slice(9)}\r\n`)
    h.exits[0]({ exitCode: 1 })
    await ended()
    expect(shown()).toBe(`${line}\r\n${notStarted(why)}\r\n`)
    expect(h.told).toEqual([[`synthetic-${key}`, `BOT_START_FAILED: ${notStarted(why)}`]])
    await vi.waitFor(async () => expect(await kept()).toEqual([]))
  })

  const hint = 'env: use -[v]S to pass options in shebang lines'
  it.each<[number, string, string, string]>([
    [126, 'Permission denied', '', 'it may not run the program'],
    [127, 'Permission denied', '', 'it may not run the program'],
    // A newer `env` adds a line of advice.
    [127, 'No such file or directory', `${hint}\r\n`, 'the program or its folder is not there']
  ])('`env` cannot run the program (%i, %s): Harnu adds why', async (exitCode, said, more, why) => {
    await terminal(startOf(await bot()))
    const text = `env: '/x y/claude': ${said}\r\n${more}`
    h.says[0](text)
    h.exits[0]({ exitCode })
    await ended()
    expect(shown()).toBe(`${text}${notStarted(why)}\r\n`)
  })

  it.each<[string, string, number]>([
    ['more before it', 'hello\r\nexecvp(3) failed.: Permission denied\r\n', 1],
    ['more after it', 'execvp(3) failed.: Permission denied\r\nhello', 1],
    ['another code', 'execvp(3) failed.: Permission denied\r\n', 0],
    ['another text', 'error: Permission denied\r\n', 1],
    ['nothing at all', '', 1]
  ])('and nothing is guessed from a session that ends with %s', async (_what, said, exitCode) => {
    const rex = await bot()
    await terminal(startOf(rex))
    if (said) h.says[0](said)
    h.exits[0]({ exitCode })
    await ended()
    expect(shown()).toBe(said)
    expect(h.told).toEqual([])
  })

  it('on Linux no argument may be longer than 128 KiB: it is said before the start', async () => {
    const long = 'x'.repeat(128 * 1024)
    const rex = await bot({}, { do: { kind: 'prompt', prompt: 'y'.repeat(90_000) } })
    await on('linux', async () => {
      const text =
        'Rex did not start: its instructions, its memory or the prompt is longer than this computer takes. Make them shorter.'
      expectRefused(await terminal({ ...startOf(rex), bootOverride: { prePrompt: long } }), text)
      expect(await kept()).toEqual([])
      // One byte less than the limit is taken.
      const most = long.slice(1)
      const s = await terminal({ ...startOf(rex), bootOverride: { prePrompt: most } })
      expectGate(s, 'child', rex.home)
    })
    // macOS has no limit for one.
    await on('darwin', async () => {
      const s = await terminal({ ...startOf(rex), bootOverride: { prePrompt: long } })
      expectGate(s, 'child', rex.home)
    })
  })

  it('100 worktrees, 1,000 projects and 200 homes start on Linux, no argument over 100 KB', async () => {
    await projects(200)
    const pinned = JSON.parse(
      await fs.readFile(path.join(h.userDataDir, 'projects.json'), 'utf8')
    ).projects.map((p: { path: string }) => p.path)
    await pin([
      ...pinned,
      ...Array.from({ length: 800 }, (_, i) => path.join(root, 'none', `${i}`))
    ])
    const dot = path.join(repo, '.git/worktrees')
    for (let i = 0; i < 100; i++) {
      const [tree, meta] = [path.join(repo, '.claude/worktrees', `w${i}`), path.join(dot, `w${i}`)]
      await fs.mkdir(tree, { recursive: true })
      await fs.mkdir(meta, { recursive: true })
      await fs.writeFile(path.join(tree, '.git'), `gitdir: ${meta}\n`)
      await fs.writeFile(path.join(meta, 'gitdir'), `${tree}/.git\n`)
      await fs.writeFile(path.join(meta, 'commondir'), '../..\n')
      await fs.writeFile(path.join(meta, 'HEAD'), 'ref: refs/heads/main\n')
    }
    const rex = await bot({}, { mode: 'act' })
    await on('linux', async () => {
      const lines = [await routineRun(61), await terminal(startOf(rex))]
      expectGate(lines[0], 'make-changes', rex.home)
      expectGate(lines[1], 'child', rex.home)
      for (const { args } of lines) {
        expect(Math.max(...args.map((a) => Buffer.byteLength(a)))).toBeLessThan(100_000)
        expect(settingsText(args)).toContain(`${repo}/.claude/worktrees/w99/.claude/settings.json`)
      }
    })
  }, 60_000)

  it('more places than the sandbox takes: nothing starts, and it says what to do', async () => {
    await projects(2600)
    const rex = await bot({}, { mode: 'act' })
    const said =
      /^Rex does not run: Harnu must close [\d,]+ places to it, more than Claude Code takes\. Delete worktrees and bot folders you do not need\.$/
    await on('linux', async () => {
      const s = await terminal(startOf(rex))
      expect(s.command).not.toBe('/usr/bin/true')
      expect(s.args.at(-1)).toMatch(said)
      expect(await failedRun(rex.routine)).toMatch(said)
    })
    expect(h.runs).toEqual([])
    // No half-made session: no record, no settings, no credential.
    for (const dir of [recordsOf(rex.id), gates(), path.join(h.userDataDir, 'scoped-mcp')])
      expect(await fs.readdir(dir).catch(() => []), dir).toEqual([])
  }, 60_000)

  it('nor a settings file over 2 MiB, in a routine that runs no commands', async () => {
    // Long names, so that it takes few projects.
    const deep = path.join(root, ...Array.from({ length: 3 }, () => 'd'.repeat(240)))
    const all = Array.from({ length: 1500 }, (_, i) => path.join(deep, `project-${i}`))
    for (const p of all) await fs.mkdir(path.join(p, '.harnu/bots/eve'), { recursive: true })
    await pin(all)
    const rex = await bot()
    expect(await failedRun(rex.routine)).toMatch(
      /^Rex does not run: Harnu must close \d+ places to it, more than Claude Code takes\./
    )
    expect(h.runs).toEqual([])
    expect(await kept()).toEqual([])
  }, 60_000)
})

describe('what a session with a shell may reach on this computer', () => {
  interface Network {
    deniedDomains: string[]
    allowUnixSockets?: string[]
  }
  const networkOf = (s: Spawned): Network | undefined =>
    (JSON.parse(settingsText(s.args)) as { sandbox?: { network: Network } }).sandbox?.network
  const servers: Server[] = []
  async function agent(name: string): Promise<string> {
    const at = path.join(root, name)
    await fs.mkdir(path.dirname(at), { recursive: true })
    const server = createServer()
    servers.push(server)
    await new Promise<void>((r) => server.listen(at, r))
    return at
  }
  const opened = (at: string): string[] | undefined =>
    process.platform === 'darwin' ? [at] : undefined
  /** What its commands may not read. */
  const readClosed = (s: Spawned): string[] =>
    (JSON.parse(settingsText(s.args)) as { sandbox: { filesystem: { denyRead: string[] } } })
      .sandbox.filesystem.denyRead
  afterEach(() => {
    delete process.env.SSH_AUTH_SOCK
    delete process.env.https_proxy
    h.addresses = null
    for (const s of servers.splice(0)) s.close()
  })

  it('a routine, a Talk, a child, a resume and a fork: each looks its addresses and the agent up again', async () => {
    const rex = await bot({}, { mode: 'act' })
    let n = 0
    const starts: [string, () => Promise<Spawned>][] = [
      ['routine', () => routineRun(120)],
      [
        'talk',
        async () => {
          const talk = await sessions.openTalk(rex.id)
          if (!talk.ok) throw new Error(talk.key)
          return terminal({ claudeSessionId: talk.sessionId })
        }
      ],
      ['child', () => child(rex, uuid(1))],
      ['resume', () => resume(uuid(1))],
      ['fork', () => fork(uuid(1))]
    ]
    for (const [what, start] of starts) {
      const address = `192.0.2.${++n}`
      h.addresses = [address]
      const at = await agent(`agent-${n}`)
      process.env.SSH_AUTH_SOCK = at
      const network = networkOf(await start())!
      expect(network.deniedDomains, what).toEqual([...LOOPBACK, address])
      expect(network.allowUnixSockets, what).toEqual(opened(at))
    }
  }, 30_000)

  it('starts with the agent closed, and this computer blocked, when something is in the way', async () => {
    const rex = await bot()
    const at = await agent('agent')
    const start = async (): Promise<Network> => networkOf(await terminal(startOf(rex)))!
    process.env.SSH_AUTH_SOCK = at
    expect((await start()).allowUnixSockets).toEqual(opened(at))

    process.env.https_proxy = 'http://192.0.2.1:8080'
    expect(await start()).not.toHaveProperty('allowUnixSockets')
    delete process.env.https_proxy

    await fs.writeFile(path.join(root, '.claude.json'), '{"env":{"HTTPS_PROXY":"x"}}')
    expect(await start()).not.toHaveProperty('allowUnixSockets')
    await fs.rm(path.join(root, '.claude.json'))

    // Where this bot, or another project's, can write.
    for (const inside of [path.join(repo, 'a'), path.join(rex.home, 'memory/a')]) {
      process.env.SSH_AUTH_SOCK = await agent(path.relative(root, inside))
      expect(await start()).not.toHaveProperty('allowUnixSockets')
    }
    process.env.SSH_AUTH_SOCK = path.join(root, 'gone')
    expect(await start()).not.toHaveProperty('allowUnixSockets')

    process.env.SSH_AUTH_SOCK = at
    h.addresses = []
    const network = await start()
    expect(network).not.toHaveProperty('allowUnixSockets')
    expect(network.deniedDomains).toEqual(LOOPBACK)
  }, 30_000)

  it('starts with the agent closed when its socket lies in a bot’s home outside every project', async () => {
    const eve = await bot({ name: 'Eve', home: 'general', folder: undefined, newRoutines: [] })
    const rex = await bot()
    const start = async (made: Made): Promise<Network> => networkOf(await terminal(startOf(made)))!

    const at = await agent('agent')
    process.env.SSH_AUTH_SOCK = at
    for (const made of [rex, eve]) expect((await start(made)).allowUnixSockets).toEqual(opened(at))

    process.env.SSH_AUTH_SOCK = await agent(path.relative(root, path.join(eve.home, 'memory/a')))
    for (const made of [rex, eve]) expect(await start(made)).not.toHaveProperty('allowUnixSockets')
  }, 30_000)

  it('starts with the agent closed when its socket lies in git’s folder, whatever git calls the checkout', async () => {
    const apart = path.join(root, 'work', 'apart')
    const gits = path.join(root, 'gits')
    git(root, 'init', '-q', '--separate-git-dir', gits, apart)
    // Git names the git folder as the checkout here. One that names the checkout itself leaves only the folder.
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const bin = path.join(root, 'bin')
    await fs.mkdir(bin)
    await fs.writeFile(
      path.join(bin, 'git'),
      `#!/bin/sh\ncase "$*" in *"worktree list"*) echo 'worktree ${apart}';; *) exec '${real}' "$@";; esac\n`,
      { mode: 0o755 }
    )
    const ada = await bot({ name: 'Ada', folder: apart, newRoutines: [] })
    process.env.SSH_AUTH_SOCK = await agent('gits/a')
    vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`)
    try {
      const s = await terminal({ ...startOf(ada), cwd: apart })
      expect(networkOf(s)).not.toHaveProperty('allowUnixSockets')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('starts with the agent closed when Claude Code’s own file names a proxy where `CLAUDE_CONFIG_DIR` points', async () => {
    const rex = await bot()
    const at = await agent('agent')
    process.env.SSH_AUTH_SOCK = at
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'conf'))
    try {
      expect(networkOf(await terminal(startOf(rex)))!.allowUnixSockets).toEqual(opened(at))
      await fs.mkdir(path.join(root, 'conf'), { recursive: true })
      await fs.writeFile(path.join(root, 'conf/.claude.json'), '{"env":{"HTTPS_PROXY":"x"}}')
      expect(networkOf(await terminal(startOf(rex)))).not.toHaveProperty('allowUnixSockets')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('starts with the agent closed when its socket is reached through a folder Harnu knows, also where no bot worked', async () => {
    const at = await agent('agent')
    const folder = path.join(root, 'work', 'other')
    await fs.mkdir(folder, { recursive: true })
    await fs.symlink(at, path.join(folder, 'hop'))
    process.env.SSH_AUTH_SOCK = path.join(folder, 'hop')
    const rex = await bot()
    expect(networkOf(await terminal(startOf(rex)))!.allowUnixSockets).toEqual(opened(at))
    await fs.writeFile(
      path.join(h.userDataDir, 'projects.json'),
      JSON.stringify({ version: 1, projects: [{ path: folder }] })
    )
    expect(networkOf(await terminal(startOf(rex)))).not.toHaveProperty('allowUnixSockets')
  })

  it('a link in `~/.ssh` to the project closes the keys in it, and the bot still works there', async () => {
    const rex = await bot()
    const key = path.join(repo, 'deploy')
    await fs.writeFile(key, '-----BEGIN OPENSSH PRIVATE KEY-----\n')
    await fs.mkdir(path.join(root, '.ssh'))
    await fs.symlink(repo, path.join(root, '.ssh/project'))
    const s = await terminal(startOf(rex))
    const { sandbox } = JSON.parse(settingsText(s.args)) as {
      sandbox: { filesystem: { denyRead: string[] } }
    }
    expect(sandbox.filesystem.denyRead).toContain(key)
    expect(sandbox.filesystem.denyRead).not.toContain(repo)
  }, 30_000)

  it('a link that one bot made where a link in `~/.ssh` leads closes nothing to the bot of another project', async () => {
    const programs = path.join(root, 'bin')
    await fs.mkdir(programs)
    await fs.mkdir(path.join(root, '.ssh'))
    await fs.symlink(path.join(repo, 'keys'), path.join(root, '.ssh/keys'))
    const rex = await bot()
    const folder = path.join(root, 'work', 'other')
    const max = await bot({ name: 'Max', folder, newRoutines: [] })
    // Rex can only make a link once a session of it ran.
    await terminal(startOf(rex))
    await fs.symlink(programs, path.join(repo, 'keys'))
    const start = async (made: Made, cwd: string): Promise<string[]> =>
      readClosed(await terminal({ ...startOf(made), cwd }))
    expect(await start(max, folder)).not.toContain(programs)
    // What Rex made outlives it, and a restart of Harnu.
    await call('bots:remove', rex.id)
    await boot()
    expect(await start(max, folder)).not.toContain(programs)
  }, 30_000)

  it('nor does one in its home, in the folder it starts in for the first time, or in its git folder', async () => {
    const programs = path.join(root, 'bin')
    await fs.mkdir(programs)
    const madeIn = async (dirs: string[]): Promise<void> => {
      await fs.rm(path.join(root, '.ssh'), { recursive: true, force: true })
      await fs.mkdir(path.join(root, '.ssh'))
      for (const [i, dir] of dirs.entries()) {
        await fs.symlink(programs, path.join(dir, 'made'))
        await fs.symlink(path.join(dir, 'made'), path.join(root, `.ssh/l${i}`))
      }
    }
    const eve = await bot({ name: 'Eve', home: 'general', folder: undefined, newRoutines: [] })
    await madeIn([path.join(eve.home, 'memory')])
    const rex = await bot()
    expect(readClosed(await terminal(startOf(rex)))).not.toContain(programs)

    // A worktree of a bare repository, and a submodule: each git folder has a name of its own.
    const bare = path.join(root, 'bare')
    const tree = path.join(root, 'work', 'tree')
    git(root, 'clone', '-q', '--bare', repo, bare)
    git(bare, 'worktree', 'add', '-q', '--detach', tree)
    const top = path.join(root, 'work', 'top')
    git(root, 'init', '-q', top)
    git(top, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', repo, 'sub')
    await fs.mkdir(path.join(tree, 'below'))
    for (const [folder, gitDir] of [
      [path.join(tree, 'below'), bare],
      [path.join(top, 'sub'), path.join(top, '.git/modules/sub')]
    ]) {
      const ada = await bot({ name: path.basename(folder), folder, newRoutines: [] })
      await madeIn([folder, gitDir])
      const closed = readClosed(await terminal({ ...startOf(ada), cwd: folder }))
      expect(closed, folder).not.toContain(programs)
    }
  }, 60_000)

  describe('a `.git` that names a repository which does not name the folder', () => {
    let key = ''
    let app = ''
    /** Harnu runs no git for a bot in a repository under a tmp folder, and all of the test is in one. */
    const notInTmp = async (): Promise<void> => {
      const { installGitGuard } = await import('../../src/main/bots/git-guard')
      installGitGuard(h.userDataDir, { tmpDirs: [path.join(root, 'tmp')] })
    }
    beforeEach(async () => {
      await notInTmp()
      key = path.join(root, 'vault', 'id_work')
      app = path.join(repo, 'app')
      await fs.mkdir(app)
      await fs.mkdir(path.dirname(key))
      await fs.writeFile(key, 'made up')
      await fs.mkdir(path.join(root, '.ssh'))
    })
    /** The operator's second link to the key, in `dir`, and the one in `~/.ssh` that leads through it. */
    const through = async (dir: string): Promise<void> => {
      await fs.symlink(path.dirname(key), path.join(dir, 'secrets'))
      await fs.symlink(path.join(dir, 'secrets/id_work'), path.join(root, '.ssh/id_work'))
    }
    const recorded = async (): Promise<string[]> =>
      (await fs.readFile(path.join(h.userDataDir, 'bot-folders'), 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map((l) => (JSON.parse(l) as { at: string }).at)

    it.each<[string, string, string]>([
      ['another repository', 'work/ops', 'work/ops/.git'],
      ['a worktree of another repository', 'work/ops', 'work/ops/.git/worktrees/ops-w1'],
      ['that worktree, for a link in it', 'work/ops-w1', 'work/ops/.git/worktrees/ops-w1'],
      ['a submodule of it', 'work/ops/.git/modules/sub', 'work/ops/.git/modules/sub'],
      ['a git folder kept apart', 'gits', 'gits'],
      ['the home folder, itself a repository', '.', '.git']
    ])(
      'opens no key to any bot: %s',
      async (_what, dir, named) => {
        const ops = path.join(root, 'work', 'ops')
        git(root, 'clone', '-q', repo, ops)
        git(ops, 'worktree', 'add', '-q', '--detach', path.join(root, 'work', 'ops-w1'))
        git(ops, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', repo, 'sub')
        git(root, 'init', '-q', '--separate-git-dir', path.join(root, 'gits'), 'work/apart')
        git(root, 'init', '-q')
        await through(path.join(root, dir))
        const rex = await bot()
        const zoe = await bot({ name: 'Zoe', folder: app, newRoutines: [] })
        const allClosed = async (when: string): Promise<void> => {
          for (const [made, cwd] of [
            [zoe, app],
            [rex, repo],
            [zoe, app]
          ] as const) {
            const s = await terminal({ ...startOf(made), cwd })
            expect(readClosed(s), `${cwd}, ${when}`).toContain(key)
          }
          expect((await recorded()).filter((at) => !inIt(repo, at))).toEqual([])
        }
        const inIt = (r: string, p: string): boolean =>
          p === r || p.startsWith(r + path.sep) || p === worktree
        await allClosed('before')
        await fs.writeFile(path.join(app, '.git'), `gitdir: ${path.join(root, named)}\n`)
        await allClosed('as a file')
        await fs.rm(path.join(app, '.git'))
        await fs.symlink(path.join(root, named), path.join(app, '.git'))
        await allClosed('as a link')
        await fs.rm(path.join(app, '.git'))
        await boot()
        await notInTmp()
        await allClosed('gone, after a restart')
      },
      60_000
    )

    it('nor does a bot that takes away the `.git` of its worktree, when the home folder is a repository', async () => {
      git(root, 'init', '-q')
      await through(root)
      const rex = await bot()
      const ada = await bot({ name: 'Ada', folder: worktree, newRoutines: [] })
      for (const gone of [false, true]) {
        if (gone) await fs.rm(path.join(worktree, '.git'))
        for (const [made, cwd] of [
          [ada, worktree],
          [rex, repo],
          [ada, worktree]
        ] as const)
          expect(readClosed(await terminal({ ...startOf(made), cwd })), cwd).toContain(key)
      }
      expect(await recorded()).not.toContain(root)
    }, 30_000)

    it('a git folder kept apart is no place of a bot’s either, and git still works there', async () => {
      const { runFile } = await import('../../src/main/spawn-runner')
      const gits = path.join(root, 'gits')
      const folder = path.join(root, 'work', 'apart')
      git(root, 'init', '-q', '--separate-git-dir', gits, folder)
      await through(gits)
      const ada = await bot({ name: 'Ada', folder, newRoutines: [] })
      for (let i = 0; i < 2; i++) {
        const s = await terminal({ ...startOf(ada), cwd: folder })
        expect(readClosed(s)).toContain(key)
        expect(readClosed(s)).not.toContain(gits)
        expect(denied(s.args)).toContain(`Edit(/${path.join(gits, 'config')})`)
        const { stdout } = await runFile('git', ['-C', folder, 'status', '--porcelain'])
        expect(stdout).toBe('?? .harnu/\n')
      }
    }, 30_000)
  })

  it('a second link of the operator’s is followed, also when Claude ever ran in the home folder', async () => {
    const real = path.join(root, 'vault', 'id_work')
    await fs.mkdir(path.dirname(real))
    await fs.writeFile(real, 'made up')
    await fs.symlink('vault', path.join(root, 'secrets'))
    await fs.mkdir(path.join(root, '.ssh'))
    await fs.symlink(path.join(root, 'secrets/id_work'), path.join(root, '.ssh/id_work'))
    await fs.writeFile(
      path.join(h.userDataDir, 'projects.json'),
      JSON.stringify({ version: 1, projects: [{ path: root }] })
    )
    const rex = await bot()
    const eve = await bot({ name: 'Eve', home: 'general', folder: undefined, newRoutines: [] })
    // The second start of each finds what the first one wrote down.
    for (const [made, cwd] of [
      [rex, repo],
      [eve, eve.home],
      [rex, repo],
      [eve, eve.home]
    ] as const) {
      const s = await terminal({ ...startOf(made), cwd })
      expect(readClosed(s)).toContain(real)
      expect(denied(s.args)).toContain(`Read(/${real})`)
    }
  }, 30_000)

  it('a link in `~/.ssh` to a folder with too many files stops the start, and it says what to remove', async () => {
    const rex = await bot()
    await fs.mkdir(path.join(root, '.ssh'))
    await fs.symlink(repo, path.join(root, '.ssh/project'))
    await fs.writeFile(path.join(repo, 'a'), '')
    const readdir = fs.readdir.bind(fs)
    const spy = vi.spyOn(fs, 'readdir').mockImplementation((async (p: string, ...more: never[]) => {
      const found = await (readdir as (...a: unknown[]) => Promise<{ name: string }[]>)(p, ...more)
      const file = found.find((e) => e.name === 'a')
      return p === repo ? Array.from({ length: 10_001 }, () => file) : found
    }) as never)
    try {
      expectRefused(
        await terminal(startOf(rex)),
        `${repo} has more than 10,000 files directly in it, and the link ${path.join(root, '.ssh/project')} leads there, so Rex does not run. Remove the link, or delete files there.`
      )
    } finally {
      spy.mockRestore()
    }
  }, 30_000)

  it('links in `~/.ssh` to what a bot’s work needs close none of it', async () => {
    const eve = await bot({ name: 'Eve', home: 'general', folder: undefined, newRoutines: [] })
    const notes = ['memory', 'journal', 'proposals'].map((n) => path.join(eve.home, n))
    for (const p of notes) await fs.mkdir(p, { recursive: true })
    const temp = await fs.realpath('/tmp')
    // The main checkout and git's folder, for a session in a linked worktree.
    const needed = [temp, repo, path.join(repo, '.git'), worktree, eve.home, ...notes]
    const not = path.join(root, 'keys')
    await fs.mkdir(not)
    await fs.mkdir(path.join(root, '.ssh'))
    for (const [i, p] of [...needed, not].entries())
      await fs.symlink(p, path.join(root, `.ssh/l${i}`))
    // What is in the temporary folder of whoever runs this is not the test's.
    const readdir = fs.readdir.bind(fs)
    let asked = 0
    const spy = vi
      .spyOn(fs, 'readdir')
      .mockImplementation((async (p: string, ...more: never[]) =>
        p === temp
          ? (asked++, [])
          : (readdir as (...a: unknown[]) => Promise<unknown>)(p, ...more)) as never)
    const s = await child(eve, uuid(1), worktree).finally(() => spy.mockRestore())
    expect(asked).toBe(1)
    const { sandbox } = JSON.parse(settingsText(s.args)) as {
      sandbox: { filesystem: { denyRead: string[] } }
    }
    expect(sandbox.filesystem.denyRead).toContain(not)
    expect(needed.filter((p) => sandbox.filesystem.denyRead.includes(p))).toEqual([])
  }, 30_000)

  it('a read-only routine has no word of it', async () => {
    await bot()
    const at = await agent('agent')
    process.env.SSH_AUTH_SOCK = at
    const s = await routineRun(120)
    expect(networkOf(s)).toBeUndefined()
    expect(settingsText(s.args)).not.toContain(at)
  })
})

describe('a folder that a bot swapped for a link', () => {
  let app = ''
  /** What is in the operator's folders, by name: nothing of a start may be added. */
  const inside = async (dir: string): Promise<string[]> =>
    (await fs.readdir(dir, { recursive: true })).filter((n) => !/^(data|work)(\/|$)/.test(n)).sort()
  const recorded = async (): Promise<string> =>
    fs.readFile(path.join(h.userDataDir, 'bot-folders'), 'utf8')
  const swap = async (at: string, to: string): Promise<void> => {
    await fs.rename(at, `${at}-old`)
    await fs.symlink(to, at)
  }
  const putBack = async (at: string): Promise<void> => {
    await fs.rm(at)
    await fs.rename(`${at}-old`, at)
  }
  const says = (at: string, real: string, name = 'Gen'): string =>
    `${at} is not the folder you chose any more: it leads to ${real} now. So ${name} does not run. Put the folder back, or choose it again in the form.`
  const inFolders = (at: string, mode = 'act'): Record<string, unknown> => ({ folders: [at], mode })
  /** A bot with its notes in the home folder, whose routine works in `at`. */
  const general = async (at: string, mode = 'act'): Promise<Made> => {
    const gen = await bot({ name: 'Gen', home: 'general', folder: undefined })
    await saveRoutine({ id: gen.routine, ...inFolders(at, mode) })
    return gen
  }
  const refusedRun = async (gen: Made, at: string, real: string): Promise<void> => {
    const params = { bot: 'Gen', path: at, real }
    await beat(61)
    await vi.waitFor(
      async () =>
        expect((await routineOf(gen.routine)).blocked).toEqual({ key: 'linkedFolder', params }),
      10_000
    )
    await settled(gen.routine)
    expect(h.runs).toEqual([])
    const { paused, failureStreak } = (await routineOf(gen.routine)).perFolder[at] ?? {}
    expect([paused, failureStreak ?? 0]).toEqual([undefined, 0])
  }
  beforeEach(async () => {
    app = path.join(repo, 'pkg', 'app')
    await fs.mkdir(app, { recursive: true })
  })

  it.each([
    ['the home folder', '.', 'act'],
    ['the home folder, for a routine that only reads', '.', 'observe'],
    ['another project', 'work/other', 'act']
  ])(
    'starts nothing there and writes nothing down: %s',
    async (_what, to, mode) => {
      const target = path.join(root, to)
      const rex = await bot({ newRoutines: [] })
      const gen = await general(app, mode)
      await terminal(startOf(rex)) // it could make a link from here on
      await child(gen, uuid(1), app)
      await swap(app, target)
      const before = await inside(target)
      const had = await recorded()
      await refusedRun(gen, app, target)
      for (const s of [
        () => terminal({ ...startOf(gen), cwd: app }),
        () => resume(uuid(1), { cwd: app }),
        () => terminal({ kind: 'claude-fork', claudeSessionId: uuid(1), cwd: app })
      ])
        expectRefused(await s(), says(app, target))
      expect(h.told.at(-1)![1]).toMatch(/^BOT_FOLDER_LINKED: /)
      expect(await inside(target)).toEqual(before)
      expect(await recorded()).toBe(had)

      await putBack(app)
      expect((await routineOf(gen.routine)).blocked).toBeUndefined()
      const s = await routineRun(61)
      expect(startedIn(s)).toBe(app)
    },
    60_000
  )

  it('a folder above it, a second link behind one of the operator’s, and a link to a link', async () => {
    const pkg = path.dirname(app)
    const mine = path.join(root, 'proj')
    await fs.symlink(repo, mine)
    const named = path.join(mine, 'pkg', 'app')
    const rex = await bot({ newRoutines: [] })
    const gen = await general(named)
    await terminal(startOf(rex))
    expect(startedIn(await routineRun(61))).toBe(app)
    await runEnds(gen.routine)
    h.runs = []

    await fs.mkdir(path.join(root, 'work', 'other', 'app'))
    await swap(pkg, path.join(root, 'work', 'other'))
    await refusedRun(gen, named, path.join(root, 'work', 'other', 'app'))
    await putBack(pkg)
    await fs.symlink(root, path.join(repo, 'hop'))
    await swap(app, path.join(repo, 'hop'))
    await refusedRun(gen, named, root)
    expect(await recorded()).not.toMatch(/work\/other|"at":"[^"]*harnu-bot-sessions-[^/"]*"/)
  }, 60_000)

  it('also when the operator renamed the project after the swap', async () => {
    const rex = await bot({ newRoutines: [] })
    const gen = await general(app)
    await terminal(startOf(rex))
    await swap(app, root)
    const renamed = path.join(root, 'work', 'portal2')
    await fs.rename(repo, renamed)
    const at = path.join(renamed, 'pkg', 'app')
    const had = await recorded()
    await bot({ name: 'Max', folder: renamed, newRoutines: [] })
    const save = call('automations:save', { id: gen.routine, ...inFolders(at) })
    await expect(save).rejects.toThrow(`${at} goes through the link ${at}. A bot can have made it`)
    expect((await stored()).automations.find((a) => a.id === gen.routine)?.folders).toEqual([app])
    expect(await recorded()).toBe(had)
  }, 30_000)

  it('the way to a bot’s home: its card, its routine, a Talk and a child say so', async () => {
    const rex = await bot()
    await child(rex, uuid(1))
    const data = path.join(repo, '.harnu')
    const away = path.join(root, 'work', 'other', 'copy')
    await fs.cp(data, away, { recursive: true })
    await swap(data, away)
    const at = path.dirname(rex.home)
    const real = path.join(away, 'bots')
    const params = { bot: 'Rex', path: at, real }
    await expectRowSays(rex.routine, 'linkedFolder', params)
    expect(await call('bots:list')).toMatchObject([
      { blocked: 'linkedFolder', way: { path: at, real } }
    ])
    expect(await call('bots:talk', rex.id)).toMatchObject({ error: 'linkedFolder', params })
    expect(await sessions.childRefusal(rex.id)).toMatchObject({ key: 'linkedFolder', params })
    expectRefused(await resume(uuid(1)), says(at, real, 'Rex'))
    await putBack(data)
    expect((await routineOf(rex.routine)).blocked).toBeUndefined()
    expectGate(await resume(uuid(1)), 'child', rex.home)
  }, 30_000)

  /** What `automations.json` holds. */
  const stored = async (): Promise<AutomationsState> =>
    JSON.parse(await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8'))
  const saves = (gen: Made, set: Record<string, unknown>): Promise<unknown> =>
    saveRoutine({ id: gen.routine, ...set })
  const chosenAt = async (gen: Made): Promise<Record<string, string> | undefined> =>
    (await stored()).automations.find((a) => a.id === gen.routine)?.realFolders

  it.each(['theirs alone', 'committed'])(
    'the operator’s own link, %s, works when they chose it; led elsewhere, only once they choose it again',
    async (whose) => {
      const disk = path.join(root, 'disk')
      const other = path.join(root, 'work', 'other')
      await fs.mkdir(disk)
      const clone = path.join(root, 'work', 'clone')
      git(root, 'clone', '-q', repo, clone)
      const link = path.join(clone, 'l')
      await fs.symlink(disk, link)
      if (whose === 'committed') {
        git(clone, 'add', '-A')
        git(clone, 'commit', '-qm', 'l')
      }
      const gen = await general(link)
      expect(await chosenAt(gen)).toEqual({ [link]: disk })
      for (let i = 0; i < 2; i++) {
        expect(startedIn(await routineRun(61))).toBe(disk)
        await runEnds(gen.routine)
        expect(startedIn(await terminal({ ...startOf(gen), cwd: link }))).toBe(disk)
      }
      h.runs = []

      await fs.rm(link)
      await fs.symlink(other, link)
      await refusedRun(gen, link, other)
      const view = async (): Promise<unknown> =>
        (await call<{ moved?: unknown }>('automations:get', gen.routine)).moved
      expect(await view()).toEqual({ [link]: other })
      // Saved whole, as the form does, with the folder that was there.
      await saves(gen, { name: 'Again', folders: [link] })
      await refusedRun(gen, link, other)
      await saves(gen, { folders: [link], chosen: [link] })
      expect(await chosenAt(gen)).toEqual({ [link]: other })
      expect(await view()).toBeUndefined()
      expect(startedIn(await routineRun(61))).toBe(other)
    },
    60_000
  )

  it('a repo bot whose project moved: its form says where it leads, and the operator chooses that', async () => {
    const rex = await bot()
    const disk = path.join(root, 'disk')
    await fs.rename(repo, disk)
    await fs.symlink(disk, repo)
    const params = { bot: 'Rex', path: repo, real: disk }
    await expectRowSays(rex.routine, 'linkedFolder', params)
    const [row] = await call<BotRow[]>('bots:list')
    expect(row).toMatchObject({
      blocked: 'linkedFolder',
      way: { path: repo, real: disk },
      leads: disk
    })
    const save = (over: object): Promise<unknown> =>
      call('bots:save', { ...row.bot, name: 'Max', newRoutines: [], ...over })
    // Another name is no choice, and neither is a real path the window sends beside it.
    expect(await save({ real: disk })).toMatchObject({ ok: true, row: { blocked: 'linkedFolder' } })
    // It led there when the form said so, and does not now.
    expect(await save({ chosen: root })).toEqual({
      ok: false,
      field: 'home',
      error: 'linkedFolder',
      params: { ...params, bot: 'Max' }
    })
    expect((await stored()).bots?.[0].real).toBe(repo)
    const yes = (await save({ chosen: disk })) as BotSaved
    expect(yes).toMatchObject({ ok: true, row: { bot: { folder: repo, real: disk } } })
    expect(yes.row).not.toHaveProperty('blocked')
    expect((await stored()).bots?.[0]).toMatchObject({ folder: repo, real: disk })
    const [free] = await call<BotRow[]>('bots:list')
    expect([free.bot.name, free.blocked, free.way, free.leads]).toEqual([
      'Max',
      undefined,
      undefined,
      undefined
    ])
    expect(startedIn(await routineRun(61))).toBe(disk)
    expect(startedIn(await terminal(startOf(rex)))).toBe(disk)
  }, 60_000)

  it('no choice: a link in a place where a bot can write, one to the SSH keys, one to the notes', async () => {
    const rex = await bot({ newRoutines: [] })
    const other = path.join(root, 'work', 'other')
    const gen = await general(other)
    await terminal(startOf(rex))
    await fs.mkdir(path.join(root, '.ssh'))
    await fs.mkdir(path.join(root, 'plain'))
    const bots = path.join(repo, 'l')
    const keys = path.join(root, 'plain', 'home')
    await fs.symlink(other, bots)
    await fs.symlink(root, keys)
    for (const at of [bots, keys]) {
      await expect(saves(gen, { folders: [other, at] })).rejects.toThrow(
        `${at} goes through the link ${at}. A bot can have made it, or it leads to a folder with your SSH keys.`
      )
      const made = { home: 'repo', name: 'Max', who: 'x', connectors: [], newRoutines: [] }
      expect(await call('bots:save', { ...made, folder: at })).toMatchObject({
        error: 'linkedChoice',
        field: 'home',
        params: { path: at, link: at }
      })
    }
    expect(await chosenAt(gen)).toEqual({ [other]: other })
    const plain = path.join(root, 'plain')
    await fs.symlink(other, path.join(plain, '.harnu'))
    await expect(bot({ name: 'Max', folder: plain })).rejects.toThrow('linkedChoice')
    expect(await fs.readdir(other)).toEqual([])
  }, 30_000)

  it('a general bot works when the operator keeps ~/Harnu on another disk', async () => {
    const disk = path.join(root, 'disk')
    await fs.mkdir(disk)
    await fs.symlink(disk, path.join(root, 'Harnu'))
    const gen = await general(app)
    expect((await stored()).bots?.[0].real).toBe(path.join(disk, 'bots', 'gen'))
    expect(startedIn(await terminal({ ...startOf(gen), cwd: app }))).toBe(app)
    const cwd = path.join(root, 'Harnu/bots/gen')
    expect(startedIn(await terminal({ ...startOf(gen), cwd }))).toBe(path.join(disk, 'bots', 'gen'))
  }, 30_000)

  it.each(['link first, folder then', 'folder first, link then'])(
    'swapped while they choose, %s: no choice, and nothing is kept',
    async (order) => {
      const other = path.join(root, 'work', 'other')
      const gen = await bot({ name: 'Gen', home: 'general', folder: undefined })
      await terminal(startOf(await bot({ newRoutines: [] })))
      const { lstat, readlink, realpath } = fs
      if (order.startsWith('link')) await swap(app, other)
      let looks = 0
      const spies = [
        vi.spyOn(fs, 'lstat').mockImplementation((async (p: string) => {
          const is = await lstat(p)
          if (p !== app || ++looks !== 1 || is.isSymbolicLink()) return is
          await swap(app, other)
          return is
        }) as typeof fs.lstat),
        vi.spyOn(fs, 'readlink').mockImplementation((async (p: string) => {
          const to = await readlink(p)
          if (p === app) await putBack(app)
          return to
        }) as typeof fs.readlink),
        vi.spyOn(fs, 'realpath').mockImplementation((async (p: string) => {
          const is = await realpath(p)
          // A second look at the way would see a folder.
          if (p === app && is === other) await putBack(app)
          return is
        }) as typeof fs.realpath)
      ]
      try {
        const save = call('automations:save', { id: gen.routine, ...inFolders(app) })
        await expect(save).rejects.toThrow(`${app} goes through the link ${app}`)
      } finally {
        spies.forEach((spy) => spy.mockRestore())
      }
      expect(looks).toBeGreaterThan(0)
      expect(await chosenAt(gen)).toBeUndefined()
    },
    30_000
  )

  it('a routine: a link is kept only where the form said it leads', async () => {
    const other = path.join(root, 'work', 'other')
    const link = path.join(root, 'l')
    await fs.symlink(app, link)
    const gen = await bot({ name: 'Gen', home: 'general', folder: undefined })
    const had = await stored()
    const save = (links?: Record<string, string>): Promise<unknown> =>
      call('automations:save', { id: gen.routine, folders: [link, other], links })
    expect(await save()).toEqual({ links: { [link]: app } })
    // It leads elsewhere when they say yes: the form asks again.
    await fs.rm(link)
    await fs.symlink(other, link)
    expect(await save({ [link]: app })).toEqual({ links: { [link]: other } })
    // It is no link any more.
    await fs.rm(link)
    await fs.mkdir(link)
    await expect(save({ [link]: other })).rejects.toThrow(`${link} goes through the link ${link}`)
    expect(await stored()).toEqual(had)
    await fs.rmdir(link)
    await fs.symlink(app, path.join(root, 'l'))
    expect(await save({ [link]: app })).toMatchObject({ id: gen.routine, folders: [link, other] })
    expect(await chosenAt(gen)).toEqual({ [link]: app, [other]: other })
    expect((await stored()).automations[0]).not.toHaveProperty('links')
    // Kept, so another field asks nothing.
    expect(await saves(gen, { name: 'Other', folders: [link, other] })).toHaveProperty('id')
    expect(
      await call('automations:save', { id: gen.routine, folders: [link], chosen: [link] })
    ).toEqual({ links: { [link]: app } })
  }, 30_000)

  it('a new bot: a link is kept only where the form said it leads, and nothing is made before', async () => {
    const other = path.join(root, 'work', 'other')
    const link = path.join(root, 'l')
    const disk = path.join(root, 'disk')
    await fs.mkdir(disk)
    await fs.symlink(repo, link)
    await fs.symlink(disk, path.join(root, 'Harnu'))
    const save = (over: object): Promise<unknown> =>
      call('bots:save', { name: 'Max', who: 'x', connectors: [], newRoutines: [], ...over })
    const asks = (at: string, real: string): object => ({
      ok: false,
      field: 'home',
      error: 'linkedAsk',
      params: { path: at, real }
    })
    const project = { home: 'repo', folder: link }
    expect(await save(project)).toEqual(asks(link, repo))
    await fs.rm(link)
    await fs.symlink(other, link)
    expect(await save({ ...project, chosen: repo })).toEqual(asks(link, other))
    const real = path.join(disk, 'bots', 'max')
    const named = path.join(root, 'Harnu/bots/max')
    expect(await save({ home: 'general' })).toEqual(asks(named, real))
    expect(await fs.readdir(disk)).toEqual([])
    expect(await fs.readdir(other)).toEqual([])
    const yes = (await save({ ...project, chosen: other })) as BotSaved
    expect([yes.ok, yes.row.bot.real, yes.row.blocked]).toEqual([true, other, undefined])
    expect(
      await save({ name: 'Zoe', home: 'general', chosen: path.join(disk, 'bots/zoe') })
    ).toMatchObject({ ok: true })
    expect((await stored()).bots?.map((b) => b.real)).toEqual([other, path.join(disk, 'bots/zoe')])
  }, 30_000)

  it('Choose folder in Needs you keeps no link: it says where it leads', async () => {
    const gone = path.join(root, 'work', 'gone')
    await fs.mkdir(gone)
    const gen = await general(gone)
    await fs.rm(gone, { recursive: true })
    await beat(61)
    await vi.waitFor(async () =>
      expect((await routineOf(gen.routine)).perFolder[gone]?.paused?.why).toBe('folder-gone')
    )
    const link = path.join(root, 'l')
    await fs.symlink(app, link)
    const act = { rowId: `folder-gone:${gone}`, action: 'chooseFolder' }
    expect(await call('automations:needsAct', { ...act, folder: link })).toEqual({
      ok: false,
      error: `${link} is a link to ${app}. Choose that folder, or add this one in the form.`
    })
    expect(await chosenAt(gen)).toEqual({ [gone]: gone })
    expect(await call('automations:needsAct', { ...act, folder: app })).toEqual({ ok: true })
    expect(await chosenAt(gen)).toEqual({ [app]: app })
  }, 30_000)

  it.runIf(process.platform === 'darwin')(
    'a link by the number of a folder has no real path to show, so it is no choice',
    async () => {
      const gen = await bot({ name: 'Gen', home: 'general', folder: undefined })
      const { dev, ino } = await fs.stat(root, { bigint: true })
      const link = path.join(root, 'work', 'l')
      await fs.symlink(`/.vol/${dev}/${ino}`, link)
      const save = call('automations:save', { id: gen.routine, folders: [link] })
      await expect(save).rejects.toThrow(`${link} goes through the link ${link}`)
    },
    30_000
  )

  it('a chosen link to the home folder is no choice, also when ~/.ssh is a link to outside it', async () => {
    const link = path.join(root, 'work', 'l')
    await fs.symlink(root, link)
    const keys = mkRealTmp('harnu-keys-')
    await fs.symlink(keys, path.join(root, '.ssh'))
    try {
      const gen = await bot({ name: 'Gen', home: 'general', folder: undefined })
      await expect(saves(gen, { folders: [link] })).rejects.toThrow('SSH keys')
    } finally {
      await fs.rm(keys, { recursive: true })
    }
  }, 30_000)

  it('a child beside a project chosen through the operator’s own link starts, and no other link leads it', async () => {
    const dev = path.join(root, 'Dev')
    await fs.symlink(path.join(root, 'work'), dev)
    const beside = path.join(root, 'work', 'beside')
    await fs.mkdir(beside)
    const rex = await bot({ folder: path.join(dev, 'portal'), newRoutines: [] })
    const start = (cwd: string): Promise<Spawned> => terminal({ ...startOf(rex), cwd })
    expect(startedIn(await start(path.join(dev, 'beside')))).toBe(beside)
    const other = path.join(root, 'work', 'other')
    await swap(beside, other)
    expectRefused(await start(path.join(dev, 'beside')), 'is not the folder you chose')
    // The link of theirs leads elsewhere now.
    const gen = await general(path.join(dev, 'portal'))
    const next = (): Promise<Spawned> => terminal({ ...startOf(gen), cwd: path.join(dev, 'next') })
    await fs.mkdir(path.join(root, 'work', 'next'))
    expect(startedIn(await next())).toBe(path.join(root, 'work', 'next'))
    await fs.rm(dev)
    await fs.symlink(root, dev)
    await fs.mkdir(path.join(root, 'next'))
    expectRefused(await next(), 'is not the folder you chose')
    // Where no link is on the way nothing changed.
    expect(
      startedIn(
        await terminal({ ...startOf(await bot({ name: 'Ada', newRoutines: [] })), cwd: other })
      )
    ).toBe(other)
  }, 30_000)

  it('a chosen link that leads to the SSH keys later starts nothing', async () => {
    const disk = path.join(root, 'disk')
    await fs.mkdir(disk)
    const link = path.join(root, 'l')
    await fs.symlink(disk, link)
    const gen = await general(link)
    await fs.symlink(disk, path.join(root, '.ssh'))
    await refusedRun(gen, link, disk)
    // It is chosen already, so another field can be saved.
    await saves(gen, { name: 'Other', folders: [link] })
    expect(await chosenAt(gen)).toEqual({ [link]: disk })
    await expect(saves(gen, { folders: [link], chosen: [link] })).rejects.toThrow('SSH keys')
  }, 30_000)

  it('below the folder they chose no link leads a child, a resume or a fork away', async () => {
    const sub = path.join(repo, 'pkg')
    const other = path.join(root, 'work', 'other')
    const rex = await bot({ newRoutines: [] })
    expectGate(await child(rex, uuid(1), sub), 'child', rex.home)
    await swap(sub, other)
    const starts = [
      () => terminal({ ...startOf(rex), cwd: sub }),
      () => resume(uuid(1), { cwd: sub }),
      () => terminal({ kind: 'claude-fork', claudeSessionId: uuid(1), cwd: sub })
    ]
    for (const start of starts) expectRefused(await start(), says(sub, other, 'Rex'))
    await putBack(sub)
    for (const start of starts.slice(1)) expect(startedIn(await start())).toBe(sub)
  }, 30_000)

  it('two routines that chose one name at two times: each keeps its own', async () => {
    const other = path.join(root, 'work', 'other')
    const link = path.join(root, 'l')
    await fs.symlink(app, link)
    const gen = await general(link)
    await fs.rm(link)
    await fs.symlink(other, link)
    const { id } = (await saveRoutine({
      name: 'Two',
      ownerBot: gen.id,
      triggers: [{ kind: 'interval', everyMinutes: 60 }],
      do: { kind: 'prompt', prompt: 'x' },
      enabled: false,
      ...inFolders(link)
    })) as { id: string }
    expect((await stored()).automations.find((a) => a.id === id)?.realFolders).toEqual({
      [link]: other
    })
    await refusedRun(gen, link, other)
  }, 30_000)

  it('chosen anew while a start is prepared: that start is off, its rules are for the old folder', async () => {
    const other = path.join(root, 'work', 'other')
    const link = path.join(root, 'l')
    await fs.symlink(app, link)
    const gen = await general(link)
    const write = fs.writeFile
    let once = true
    const late = vi.spyOn(fs, 'writeFile').mockImplementation(async (...a) => {
      await write(...a)
      if (!once || !String(a[0]).includes('bot-gates')) return
      once = false
      await fs.rm(link)
      await fs.symlink(other, link)
      await saves(gen, { folders: [link], chosen: [link] })
    })
    try {
      expectRefused(await terminal({ ...startOf(gen), cwd: link }), says(link, other))
    } finally {
      late.mockRestore()
    }
    expect(once).toBe(false)
    expect(startedIn(await terminal({ ...startOf(gen), cwd: link }))).toBe(other)
  }, 30_000)

  it('no door but the choice changes where a folder is, and an older store works', async () => {
    const link = path.join(root, 'l')
    const other = path.join(root, 'work', 'other')
    await fs.symlink(app, link)
    const rex = await bot({ name: 'Rex', newRoutines: [] })
    const gen = await general(link)
    await fs.rm(link)
    await fs.symlink(other, link)
    const had = { bots: [repo, path.join(root, 'Harnu/bots/gen')], project: { [link]: app } }
    const now = async (): Promise<typeof had> => ({
      bots: (await stored()).bots!.map((b) => b.real!),
      project: (await chosenAt(gen))!
    })
    expect(await now()).toEqual(had)
    const { version } = await stored()
    const forged = { realFolders: { [link]: other } }
    const { putAutomation, rewriteAutomations, transactBots, updateAutomationForAgent } = shell
    const doors: [string, () => Promise<unknown>][] = [
      ['the switch', () => call('automations:setEnabled', gen.routine, false)],
      ['the switch, on', () => call('automations:setEnabled', gen.routine, true)],
      ['another field', () => saves(gen, { name: 'Other', folders: [link], ...forged })],
      [
        'a bot’s name',
        () =>
          call('bots:save', {
            id: gen.id,
            name: 'Two',
            home: 'general',
            connectors: [],
            newRoutines: [],
            real: other
          })
      ],
      [
        'another bot',
        () =>
          bot({ name: 'Zoe', folder: other, newRoutines: [] }).then((z) =>
            call('bots:remove', z.id)
          )
      ],
      [
        'a session’s update',
        () =>
          updateAutomationForAgent({
            id: gen.routine,
            set: { prompt: 'x', folders: [link], ...forged } as never
          })
      ],
      ['a pin', () => shell.setWorkerPinned(gen.routine, true)],
      ['the engine', () => beat(61).then(() => settled(gen.routine))],
      ['a write', () => putAutomation(gen.routine, (a) => ({ ...a!, ...forged }))],
      ['Needs you', () => rewriteAutomations((all) => all.map((a) => ({ ...a, ...forged })))],
      [
        'a suggestion',
        () =>
          transactBots((s) => ({
            next: {
              ...s,
              bots: s.bots!.map((b) => ({ ...b, real: other })),
              automations: s.automations.map((a) => ({ ...a, ...forged }))
            },
            result: null
          }))
      ],
      ['a restart', () => boot()]
    ]
    for (const [door, goes] of doors) {
      await goes()
      expect(await now(), door).toEqual(had)
    }
    // The same version of the file, with the field and without it.
    expect(version).toBe(2)
    expect((await stored()).version).toBe(2)
    // A project a session puts there has none.
    await updateAutomationForAgent({ id: gen.routine, set: { folders: [link, other] } })
    expect(await chosenAt(gen)).toEqual(had.project)
    // The operator picks another folder in place of one that is gone.
    await fs.rm(link)
    await beat(61)
    await vi.waitFor(async () =>
      expect((await routineOf(gen.routine)).perFolder[link]?.paused?.why).toBe('folder-gone')
    )
    const picked = path.join(root, 'l2')
    await fs.symlink(app, picked)
    const act = { rowId: `folder-gone:${link}`, action: 'chooseFolder' }
    expect(await call('automations:needsAct', { ...act, folder: picked })).toMatchObject({
      ok: false
    })
    expect(await call('automations:needsAct', { ...act, folder: app })).toEqual({ ok: true })
    expect(await chosenAt(gen)).toEqual({ [app]: app })
    expect(rex.id).toBeTruthy()
  }, 60_000)

  it('without a real path kept, a start needs a way with no link at all', async () => {
    const link = path.join(root, 'l')
    await fs.symlink(repo, link)
    const rex = await bot({ folder: link })
    const ada = await bot({ name: 'Ada' })
    const gen = await general(app)
    const file = path.join(h.userDataDir, 'automations.json')
    const { bots, automations, ...rest } = await stored()
    const older = {
      ...rest,
      bots: bots!.map(({ real: _r, ...b }) => b),
      automations: automations.map(({ realFolders: _f, ...a }) => a)
    }
    await fs.writeFile(file, JSON.stringify(older))
    await boot()
    expectRefused(await terminal({ ...startOf(rex), cwd: repo }), says(link, repo, 'Rex'))
    expectGate(await terminal(startOf(ada)), 'child', ada.home)
    expect(startedIn(await terminal({ ...startOf(gen), cwd: app }))).toBe(app)
    await saves(gen, { name: 'Other' })
    expect(await chosenAt(gen)).toBeUndefined()
    const pkg = path.dirname(app)
    await swap(pkg, path.join(root, 'work'))
    await fs.mkdir(path.join(root, 'work', 'app'))
    expectRefused(
      await terminal({ ...startOf(gen), cwd: app }),
      says(app, path.join(root, 'work', 'app'))
    )
    await putBack(pkg)
    await swap(app, path.join(root, 'work', 'other'))
    expectRefused(
      await terminal({ ...startOf(gen), cwd: app }),
      says(app, path.join(root, 'work', 'other'))
    )
  }, 30_000)

  it('a program with `=` in its path starts as it is, without `env`', async () => {
    const at = path.join(root, 'a=b')
    await fs.mkdir(at)
    h.claude = path.join(at, 'claude')
    await fs.copyFile('/usr/bin/true', h.claude)
    await fs.chmod(h.claude, 0o755)
    const s = await terminal(startOf(await bot({ newRoutines: [] })))
    expect(s.typed!.slice(0, 1)).toEqual([h.claude])
    expect(startedIn(s)).toBe(repo)
  })

  it('swapped after the gate was made: the last look refuses, in a terminal and for a routine', async () => {
    const rex = await bot({ newRoutines: [] })
    const gen = await general(app)
    await terminal(startOf(rex))
    const pkg = path.dirname(app)
    const away = path.join(root, 'work', 'other')
    await fs.mkdir(path.join(away, 'app'))
    const write = fs.writeFile
    const late = vi.spyOn(fs, 'writeFile').mockImplementation(async (...a) => {
      await write(...a)
      if (String(a[0]).includes('bot-gates')) await swap(pkg, away)
    })
    try {
      await refusedRun(gen, app, path.join(away, 'app'))
      await putBack(pkg)
      expect((await routineOf(gen.routine)).blocked).toBeUndefined()
      expectRefused(
        await terminal({ ...startOf(gen), cwd: app }),
        says(app, path.join(away, 'app'))
      )
    } finally {
      late.mockRestore()
    }
    expect(await fs.readdir(path.join(h.userDataDir, 'bot-gates'))).toHaveLength(1) // Rex's
  }, 30_000)

  it('swapped while the start is prepared: nothing is written there or down', async () => {
    git(root, 'init', '-q')
    const rex = await bot({ newRoutines: [] })
    const gen = await general(app)
    await terminal(startOf(rex))
    const had = await recorded()
    const now = async (): Promise<void> => {
      h.onFile = h.onSandbox = null
      await swap(app, root)
    }
    for (const when of ['the sandbox', 'rev-parse', 'worktree']) {
      const before = await inside(root)
      if (when === 'the sandbox') h.onSandbox = now
      else
        h.onFile = async (argv) => (argv.includes(when) && argv.includes(app) ? now() : undefined)
      expectRefused(await terminal({ ...startOf(gen), cwd: app }), says(app, root))
      expect([h.onFile, h.onSandbox]).toEqual([null, null])
      expect(await inside(root)).toEqual(before)
      await putBack(app)
    }
    expect(await recorded()).toBe(had)
  }, 30_000)

  it('swapped after the last look: the session is in the folder that was looked at', async () => {
    const gen = await general(app)
    const s = await routineRun(61)
    await swap(app, root)
    expect(startedIn(s)).toBe(`${app}-old`)
    await putBack(app)
    const t = await terminal({ ...startOf(gen), cwd: app })
    await swap(app, root)
    expect(startedIn(t)).toBe(`${app}-old`)
  }, 30_000)

  it('a shelved worktree is not restored through it: the link is told, with a store that cannot be read too', async () => {
    await terminal({ ...startOf(await general(app)), cwd: app })
    const pkg = path.dirname(app)
    const gone = path.join(pkg, 'shelved')
    expect(await sessions.newLinkOn(gone)).toBeNull()
    await swap(pkg, root)
    expect(await sessions.newLinkOn(gone)).toBe(pkg)
    sessions.setBotStore(async () => Promise.reject(new Error('unread')))
    expect(await sessions.newLinkOn(gone)).toBe(pkg)
  })

  it('nor through one that came with a pull; where no bot ever worked, a link holds nothing up', async () => {
    const at = path.join(root, 'work', 'clone', 'trees')
    await fs.mkdir(path.dirname(at))
    // As git lists it: the real path.
    const list = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo })
    expect(String(list)).toContain(`worktree ${worktree}\n`)
    await fs.symlink(root, at)
    expect(await sessions.newLinkOn(path.join(at, 'w'))).toBeNull()
    await terminal(startOf(await bot({ newRoutines: [] })))
    expect(await sessions.newLinkOn(path.join(at, 'w'))).toBe(at)
  })

  it('a terminal’s shells see the real folder in PWD: fresh, resumed and forked', async () => {
    // The real terminal library, in a process of its own: it can take the one of the tests down.
    const open = `const [pty, program, args, cwd] = JSON.parse(process.argv[1])
      const p = require(pty).spawn(program, args, { cwd, env: { PATH: process.env.PATH }, cols: 400 })
      let said = ''
      p.onData((d) => (said += d))
      p.onExit(() => { console.log(JSON.stringify([p.pid, said])); process.exit() })`
    const library = path.resolve('node_modules/node-pty')
    await fs.writeFile(
      path.join(repo, 'pkg', 'build.sh'),
      'cd "$(dirname "$0")/.." && echo "built in $(pwd)"\n'
    )
    const rex = await bot({ newRoutines: [] })
    await child(rex, uuid(1))
    for (const s of [await terminal(startOf(rex)), await resume(uuid(1)), await fork(uuid(1))]) {
      const script = 'pwd; echo "$PWD"; sh pkg/build.sh; echo "pid $$"'
      const typed = [...s.typed!.slice(0, s.typed!.indexOf(s.command)), '/bin/sh', '-c', script]
      const given = JSON.stringify([library, typed[0], typed.slice(1), s.cwd])
      const out = execFileSync(process.execPath, ['-e', open, given], { encoding: 'utf8' })
      const [pid, said] = JSON.parse(out) as [number, string]
      expect(said.trim().split('\r\n')).toEqual([repo, repo, `built in ${repo}`, `pid ${pid}`])
    }
  }, 30_000)

  describe('is no longer the folder the operator chose', () => {
    let clone = ''
    /** Where the links lead: a folder that does not hold the clone, or that alone would stop the start. */
    let out = ''
    const pkgApp = path.join('pkg', 'app')
    const commit = (at: string, message = 'link'): void => {
      git(at, 'add', '-A')
      git(at, 'commit', '-qm', message)
    }
    const pull = async (at: string): Promise<void> => git(at, 'pull', '-q')
    const linked = (at: string): Promise<string> => fs.readlink(at)
    beforeEach(async () => {
      clone = path.join(root, 'work', 'clone')
      out = path.join(root, 'out', 'far')
      mkdirSync(out, { recursive: true })
      await fs.writeFile(path.join(app, 'keep'), '')
      commit(repo, 'app')
    })

    it.each<[string, (at: string) => Promise<void>]>([
      ['a plain pull of a committed one', async () => pull(clone)],
      [
        'one that `git reset` left behind',
        async () => {
          await pull(clone)
          git(clone, 'reset', '-q', 'HEAD~1')
        }
      ],
      [
        'a copy, without git',
        async (at) => {
          await fs.rm(at, { recursive: true })
          await fs.cp(app, at, { verbatimSymlinks: true, recursive: true })
        }
      ]
    ])(
      '%s, after the routine was saved: refused, and nothing written down',
      async (_what, arrive) => {
        git(root, 'clone', '-q', repo, clone)
        const at = path.join(clone, pkgApp)
        const gen = await general(at)
        await terminal(startOf(await bot({ newRoutines: [] })))
        const had = await recorded()
        await fs.rm(app, { recursive: true })
        await fs.symlink(out, app)
        commit(repo)
        await arrive(at)
        expect(await linked(at)).toBe(out)
        await refusedRun(gen, at, out)
        expectRefused(await terminal({ ...startOf(gen), cwd: at }), says(at, out))
        expect(await recorded()).toBe(had)
        expect(await inside(out)).toEqual([])
      },
      30_000
    )

    it('while a pull still writes files, before git lists the link', async () => {
      git(root, 'clone', '-q', repo, clone)
      const go = path.join(root, 'go')
      const wait = `while [ ! -e '${go}' ]; do sleep 0.05; done; cat`
      git(clone, 'config', 'filter.slow.smudge', wait)
      const at = path.join(clone, pkgApp)
      const gen = await general(at)
      await fs.rm(app, { recursive: true })
      await fs.symlink(out, app)
      await fs.writeFile(path.join(repo, '.gitattributes'), 'z filter=slow\n')
      await fs.writeFile(path.join(repo, 'z'), 'last')
      commit(repo)
      const pulls = promisify(execFile)('git', ['pull', '-q'], { cwd: clone })
      try {
        await vi.waitFor(async () => expect(await linked(at)).toBe(out), 10_000)
        const listed = execFileSync('git', ['ls-files', '-s', pkgApp], { cwd: clone })
        expect(String(listed)).not.toMatch(/^120000/)
        await refusedRun(gen, at, out)
      } finally {
        await fs.writeFile(go, '')
        await pulls
      }
    }, 30_000)

    it('in what was a submodule, and behind a second link', async () => {
      const lib = path.join(root, 'work', 'lib')
      git(root, 'clone', '-q', repo, lib)
      const allow = ['-c', 'protocol.file.allow=always']
      git(repo, ...allow, 'submodule', '--quiet', 'add', lib, 'vendor')
      git(repo, 'commit', '-qm', 'vendor')
      git(root, ...allow, 'clone', '-q', '--recurse-submodules', repo, clone)
      const at = path.join(clone, 'vendor', pkgApp)
      const gen = await general(at)
      git(repo, 'rm', '-qf', 'vendor')
      await fs.mkdir(path.join(repo, 'vendor', 'pkg'), { recursive: true })
      await fs.symlink('../second', path.join(repo, 'vendor', pkgApp))
      await fs.symlink(out, path.join(repo, 'vendor', 'second'))
      commit(repo)
      await pull(clone)
      await fs.rm(at, { recursive: true, force: true })
      git(clone, 'reset', '-q', '--hard')
      expect(await linked(at)).toBe('../second')
      await refusedRun(gen, at, out)
    }, 30_000)
  })

  it('in the other places where a bot can write: temporary folders and npm’s logs', async () => {
    await bot({ newRoutines: [] })
    const tmp = path.join(root, 'claude-tmp')
    const mine = `claude-${process.getuid!()}`
    vi.stubEnv('CLAUDE_CODE_TMPDIR', tmp)
    const dirs = [path.join(homedir(), '.npm', '_logs'), path.join(tmp, mine)]
    try {
      for (const d of dirs) {
        expect(d.startsWith(root), d).toBe(true)
        await fs.mkdir(d, { recursive: true })
        await fs.symlink(root, path.join(d, 'l'))
        expect(await sessions.botLinkOn(path.join(d, 'l'))).toBe(path.join(d, 'l'))
      }
    } finally {
      vi.unstubAllEnvs()
    }
    // `/tmp` is itself a link on macOS, and a folder on Linux.
    const at = path.join(await fs.realpath('/tmp'), mine)
    await fs.mkdir(at, { recursive: true })
    const own = await fs.mkdtemp(path.join(at, 'harnu-test-'))
    try {
      await fs.symlink(root, path.join(own, 'l'))
      expect(await sessions.botLinkOn(path.join(own, 'l'))).toBe(path.join(own, 'l'))
    } finally {
      await fs.rm(own, { recursive: true })
    }
  })

  it('where only a session’s record still says that a bot worked', async () => {
    const other = path.join(root, 'work', 'other')
    const gen = await bot({ name: 'Gen', home: 'general', folder: undefined, newRoutines: [] })
    await terminal({ ...startOf(gen), cwd: other })
    await fs.rm(path.join(h.userDataDir, 'bot-folders'))
    await boot()
    await sessions.seeRecords()
    await fs.symlink(root, path.join(other, 'l'))
    expect(await sessions.botLinkOn(path.join(other, 'l'))).toBe(path.join(other, 'l'))
  }, 30_000)

  it('the way to its notes swapped while the start is prepared, or after the gate was made', async () => {
    const rex = await bot({ newRoutines: [] })
    await terminal(startOf(rex))
    const data = path.join(repo, '.harnu')
    const away = path.join(root, 'work', 'other', 'copy')
    await fs.cp(data, away, { recursive: true })
    const had = await recorded()
    const cwd = path.join(root, 'work', 'other')
    h.onSandbox = async () => {
      h.onSandbox = null
      await swap(data, away)
    }
    expectRefused(
      await terminal({ ...startOf(rex), cwd }),
      says(rex.home, path.join(away, 'bots', 'rex'), 'Rex')
    )
    await putBack(data)
    expect(await recorded()).toBe(had)
    const write = fs.writeFile
    const late = vi.spyOn(fs, 'writeFile').mockImplementation(async (...a) => {
      await write(...a)
      if (String(a[0]).includes('bot-gates')) await swap(data, away)
    })
    try {
      expectRefused(
        await terminal({ ...startOf(rex), cwd }),
        says(rex.home, path.join(away, 'bots', 'rex'), 'Rex')
      )
    } finally {
      late.mockRestore()
    }
  }, 30_000)

  it('swapped between the look at each step and the look at where it leads, and put back', async () => {
    const gen = await general(app)
    const { realpath } = fs
    let looks = 0
    const spy = vi.spyOn(fs, 'realpath').mockImplementation((async (p: string) => {
      // The first is where the chosen name leads; the second comes after the look for links below it.
      if (p !== app || ++looks !== 2) return realpath(p)
      await swap(app, root)
      const led = await realpath(p)
      await putBack(app)
      return led
    }) as typeof fs.realpath)
    try {
      expectRefused(await terminal({ ...startOf(gen), cwd: app }), says(app, root))
      expect(looks).toBe(2)
    } finally {
      spy.mockRestore()
    }
  })

  it('swapped while a session of it runs, its verbs reach nothing', async () => {
    expect(await (await sessions.repoTest(app))(app)).toBe(true)
    await swap(app, root)
    const has = await sessions.repoTest(app)
    for (const p of [app, root, path.join(root, 'work', 'other')])
      expect(await has(p), p).toBe(false)
  })

  it('a `.git` that names another repository gives the session nothing of it', async () => {
    const { installGitGuard } = await import('../../src/main/bots/git-guard')
    installGitGuard(h.userDataDir, { tmpDirs: [path.join(root, 'tmp')] })
    // A dotfiles repository of the operator's, linked whole, with a key deeper in it.
    const ops = path.join(root, 'work', 'ops')
    git(root, 'clone', '-q', repo, ops)
    await fs.mkdir(path.join(ops, 'deep'))
    await fs.writeFile(path.join(ops, 'deep', 'id'), '-----BEGIN OPENSSH PRIVATE KEY-----\n')
    await fs.mkdir(path.join(root, '.ssh'))
    await fs.symlink(ops, path.join(root, '.ssh', 'dots'))
    const gen = await general(app)
    await fs.writeFile(path.join(app, '.git'), `gitdir: ${ops}/.git\n`)
    for (let i = 0; i < 2; i++) {
      const s = await terminal({ ...startOf(gen), cwd: app })
      const { sandbox } = JSON.parse(settingsText(s.args)) as {
        sandbox: { filesystem: { denyRead: string[] } }
      }
      expect(sandbox.filesystem.denyRead).toContain(ops)
    }
    const has = await sessions.repoTest(app)
    expect([await has(ops), await has(ops, true), await has(app)]).toEqual([false, false, true])
  }, 30_000)
})

describe('one bot does not stop the others', () => {
  const other = (): string => path.join(root, 'work', 'other')
  const closedTo = (argv: string[]): { rules: string[]; read: string[]; write: string[] } => {
    const { permissions, sandbox } = JSON.parse(settingsText(argv))
    const { denyRead, denyWrite } = sandbox.filesystem
    return { rules: permissions.deny, read: denyRead, write: denyWrite }
  }
  const pin = (folder: string): Promise<void> =>
    fs.writeFile(
      path.join(h.userDataDir, 'projects.json'),
      JSON.stringify({ version: 1, projects: [{ path: folder }] })
    )

  it.each<[string, number]>([
    ['.harnu/bots', 0],
    ['.harnu/bots', 0o311],
    ['.harnu', 0],
    ['.harnu/bots/eve', 0]
  ])(
    'that closes its own %s (%i): the others close it by its name, and start',
    async (at, mode) => {
      const eve = await bot({ name: 'Eve', folder: other(), newRoutines: [] })
      await pin(other())
      const rex = await bot({}, { mode: 'act' })
      await fs.chmod(path.join(other(), at), mode)
      try {
        const lines = [await routineRun(61), await child(rex, uuid(1)), await resume(uuid(1))]
        for (const s of lines) {
          expect(s.command).toBe('/usr/bin/true')
          const c = closedTo(s.args)
          const inIt = (p: string): boolean => p === eve.home || eve.home.startsWith(p + path.sep)
          expect(c.read.some(inIt) && c.write.some(inIt)).toBe(true)
          expect(c.rules.some((r) => r.startsWith('Read(') && inIt(r.slice(6, -4)))).toBe(true)
        }
      } finally {
        await fs.chmod(path.join(other(), at), 0o755)
      }
    }
  )

  const mac = process.platform === 'darwin'
  const modeOf = async (p: string): Promise<number> => (await fs.stat(p)).mode & 0o7777
  const listed = (): Promise<unknown> => Promise.all([views(), call('bots:list')])

  it.each(['work/portal/app', 'work/portal-w1'])(
    'that swaps `.git` in %s for a pipe while Harnu looks: a start still ends',
    async (name) => {
      const folder = path.join(root, name)
      const dotGit = path.join(folder, '.git')
      await fs.mkdir(folder, { recursive: true })
      const ada = await bot({ name: 'Ada', folder, newRoutines: [] })
      // Known from here on as a folder where a bot worked.
      await terminal({ ...startOf(ada), cwd: folder })
      if (name.endsWith('app')) await fs.writeFile(dotGit, 'gitdir: elsewhere\n')
      const cwd = name.endsWith('app') ? folder : repo
      const rex = name.endsWith('app') ? ada : await bot()
      let swapped = 0
      const [open, lstat, readFile] = [fs.open, fs.lstat, fs.readFile].map((f) => f.bind(fs)) as [
        (...a: unknown[]) => Promise<never>,
        (...a: unknown[]) => Promise<never>,
        (...a: unknown[]) => Promise<never>
      ]
      const swap = async (p: unknown): Promise<void> => {
        if (p === dotGit && swapped++ === 0) await makePipe(dotGit)
      }
      const before = (call: typeof open) =>
        (async (p: string, ...more: never[]) => (await swap(p), call(p, ...more))) as never
      const spies = [
        vi.spyOn(fs, 'open').mockImplementation(before(open)),
        vi.spyOn(fs, 'readFile').mockImplementation(before(readFile)),
        // A look before the read finds what was there.
        vi.spyOn(fs, 'lstat').mockImplementation((async (p: string, ...more: never[]) => {
          const stats = await lstat(p, ...more)
          await swap(p)
          return stats
        }) as never)
      ]
      const s = await endsWith(terminal({ ...startOf(rex), cwd }), [dotGit])
      for (const spy of spies) spy.mockRestore()
      expect(swapped).toBeGreaterThan(0)
      expect(s).not.toBe('hangs')
      expectGate(s as Spawned, 'child', rex.home)
    },
    30_000
  )

  it('that closes the folder its project’s bots share: a start opens it again', async () => {
    const eve = await bot({ name: 'Eve', newRoutines: [] })
    const rex = await bot()
    for (const at of ['.harnu/bots', '.harnu'])
      for (const mode of [0, 0o311]) {
        const closed = path.join(repo, at)
        await fs.chmod(closed, mode)
        // Looking at the bots changes nothing.
        await listed()
        expect(await modeOf(closed)).toBe(mode)
        const s = await terminal(startOf(rex))
        expectGate(s, 'child', rex.home)
        expect(closedTo(s.args).read).toContain(eve.home)
        expect(await modeOf(closed)).toBe(mode | 0o700)
        await fs.chmod(closed, 0o755)
      }
  })

  it('what else is set on that folder stays: its other rights, setgid and sticky', async () => {
    const rex = await bot()
    const bots = path.dirname(rex.home)
    // The system takes setgid only for a group the user is in.
    await fs.chown(bots, process.getuid!(), process.getgid!())
    await fs.chmod(bots, 0o3070)
    expect(await modeOf(bots)).toBe(0o3070)
    expectGate(await terminal(startOf(rex)), 'child', rex.home)
    expect(await modeOf(bots)).toBe(0o3770)
  })

  /** A project inside the project of Rex, with a bot of its own. */
  async function inner(): Promise<{ eve: Made; at: string; between: string }> {
    const between = path.join(repo, 'packages')
    const at = path.join(between, 'inner')
    await fs.mkdir(at, { recursive: true })
    return { eve: await bot({ name: 'Eve', folder: at }), at, between }
  }

  it('that closes a folder on the way to a project inside its own', async () => {
    await bot({ newRoutines: [] })
    const { eve, at, between } = await inner()
    expectGate(await child(eve, uuid(1), at), 'child', eve.home)
    const starts: [string, () => Promise<Spawned>][] = [
      ['child', () => terminal({ ...startOf(eve), cwd: at })],
      ['child', () => resume(uuid(1), { cwd: at })],
      ['read-only', () => routineRun(61)]
    ]
    for (const [column, start] of starts) {
      await fs.chmod(between, 0)
      await listed()
      expect(await modeOf(between)).toBe(0)
      const s = await start()
      expectGate(s, column as BotColumn, eve.home)
      expect(startedIn(s)).toBe(at)
    }
    await fs.chmod(between, 0)
    expect(await sessions.childRefusal(eve.id)).toBeNull()
    await fs.chmod(between, 0)
    const { sessionId } = await call<{ sessionId: string }>('bots:talk', eve.id)
    await fs.chmod(between, 0)
    expectGate(await terminal({ claudeSessionId: sessionId, cwd: at }), 'talk', eve.home)
    expect((await routineOf(eve.routine)).perFolder[at]?.paused).toBeUndefined()
  }, 30_000)

  it('that closes a folder on the way to where another works', async () => {
    const rex = await bot()
    const between = path.join(repo, 'tools')
    const at = path.join(between, 'app')
    await fs.mkdir(at, { recursive: true })
    await child(rex, uuid(1), at)
    const open = closedTo((await resume(uuid(1), { cwd: at })).args).write
    expect(open).toContain(`${at}/.claude/settings.json`)
    await fs.chmod(between, 0)
    const s = await resume(uuid(1), { cwd: at })
    expectGate(s, 'child', rex.home)
    // The gate is the one of that folder, not of the nearest that could be opened.
    expect(closedTo(s.args).write).toEqual(open)
    expect(startedIn(s)).toBe(at)
    expect(await modeOf(between)).toBe(0o700)
  })

  it('that closes a folder in a project where only its routine works', async () => {
    const at = path.join(other(), 'packages', 'inner')
    await fs.mkdir(at, { recursive: true })
    const eve = await bot({ name: 'Eve', folder: at, newRoutines: [] })
    const rex = await bot({ home: 'general', folder: undefined })
    await call('automations:save', { id: rex.routine, folders: [other()] })
    await fs.chmod(path.dirname(at), 0)
    try {
      const s = await terminal({ ...startOf(eve), cwd: at })
      expectGate(s, 'child', eve.home)
      expect(startedIn(s)).toBe(at)
      expect(await modeOf(path.dirname(at))).toBe(0o700)
    } finally {
      await fs.chmod(path.dirname(at), 0o755)
    }
  })

  it('a folder that opens is left as it is, whatever else is set on it', async () => {
    const rex = await bot()
    const bots = path.dirname(rex.home)
    // Not to be written in: Harnu’s own right to look is all a start needs.
    await fs.chmod(bots, 0o555)
    if (mac) {
      execFileSync('/bin/chmod', ['+a', 'everyone deny delete', bots])
      execFileSync('/usr/bin/chflags', ['uchg', bots])
    }
    const now = async (): Promise<unknown> => [
      await modeOf(bots),
      mac && String(execFileSync('/bin/ls', ['-ldeO', bots]))
    ]
    const before = await now()
    try {
      expectGate(await terminal(startOf(rex)), 'child', rex.home)
      expect(await now()).toEqual(before)
    } finally {
      if (mac) {
        execFileSync('/usr/bin/chflags', ['nouchg', bots])
        execFileSync('/bin/chmod', ['-N', bots])
      }
      await fs.chmod(bots, 0o755)
    }
  })

  it('a folder closed above every project of a bot is not Harnu’s to open', async () => {
    const at = path.join(root, 'work', 'shut', 'inner')
    await fs.mkdir(at, { recursive: true })
    const eve = await bot({ name: 'Eve', folder: at, newRoutines: [] })
    await bot()
    await fs.chmod(path.dirname(at), 0)
    try {
      expect((await terminal({ ...startOf(eve), cwd: at })).command).not.toBe('/usr/bin/true')
      expect(await modeOf(path.dirname(at))).toBe(0)
    } finally {
      await fs.chmod(path.dirname(at), 0o755)
    }
  })

  it('a link on the way to a project inside is not followed', async () => {
    await bot()
    const { eve, at, between } = await inner()
    const elsewhere = path.join(root, 'elsewhere')
    await fs.rename(between, path.join(root, 'moved'))
    await fs.mkdir(path.join(elsewhere, 'inner'), { recursive: true })
    await fs.symlink(elsewhere, between)
    await fs.chmod(path.join(elsewhere, 'inner'), 0)
    try {
      expect((await terminal({ ...startOf(eve), cwd: at })).command).not.toBe('/usr/bin/true')
      expect(await modeOf(path.join(elsewhere, 'inner'))).toBe(0)
    } finally {
      await fs.chmod(path.join(elsewhere, 'inner'), 0o755)
    }
  })

  it.runIf(mac)('that also locks the folder (uchg): the lock goes', async () => {
    const eve = await bot({ name: 'Eve', newRoutines: [] })
    const rex = await bot()
    for (const [flag, at] of [
      ['uchg', '.harnu'],
      ['uappnd', '.harnu/bots']
    ]) {
      const closed = path.join(repo, at)
      await fs.chmod(closed, 0)
      execFileSync('/usr/bin/chflags', [flag, closed])
      try {
        const s = await terminal(startOf(rex))
        expectGate(s, 'child', rex.home)
        expect(closedTo(s.args).read).toContain(eve.home)
      } finally {
        execFileSync('/usr/bin/chflags', ['0', closed])
        await fs.chmod(closed, 0o755)
      }
    }
  })

  const rightsOf = (p: string): string[] =>
    String(execFileSync('/bin/ls', ['-lde', p]))
      .split('\n')
      .slice(1, -1)
      .map((l) => l.replace(/^ \d+: /, ''))

  it.runIf(mac)('nor with a list of rights of macOS: what else the list says stays', async () => {
    const eve = await bot({ name: 'Eve', newRoutines: [] })
    const rex = await bot()
    const bots = path.dirname(rex.home)
    const chmod = (...a: string[]): unknown => execFileSync('/bin/chmod', [...a, bots])
    chmod('+a', 'group:staff allow list,search,readattr')
    chmod('+a', 'everyone deny list,search,delete')
    const warned = vi.spyOn(console, 'warn')
    try {
      await listed()
      expect(rightsOf(bots).join()).toContain('everyone deny list')
      const s = await terminal(startOf(rex))
      expectGate(s, 'child', rex.home)
      expect(closedTo(s.args).read).toContain(eve.home)
      expect(rightsOf(bots).sort()).toEqual([
        'group:everyone deny delete',
        'group:staff allow list,search,readattr'
      ])
      expect(warned.mock.calls.flat().join()).not.toContain('list of rights')
    } finally {
      warned.mockRestore()
      chmod('-N')
    }
  })

  it.runIf(mac)('nor with an entry the folder has from the one above it', async () => {
    const rex = await bot()
    const bots = path.dirname(rex.home)
    try {
      execFileSync('/bin/chmod', ['+ai', 'everyone deny list,search,delete', bots])
      expect(rightsOf(bots)).toEqual(['group:everyone inherited deny list,search,delete'])
      expectGate(await terminal(startOf(rex)), 'child', rex.home)
      // The system writes what is left of it as an entry of the folder’s own.
      expect(rightsOf(bots)).toEqual(['group:everyone deny delete'])
    } finally {
      execFileSync('/bin/chmod', ['-N', bots])
    }
  })

  it.runIf(mac)('a list that hides itself goes whole, and the log names the folder', async () => {
    const eve = await bot({ name: 'Eve', newRoutines: [] })
    const rex = await bot()
    const bots = path.dirname(rex.home)
    const warned = vi.spyOn(console, 'warn')
    try {
      for (const denied of [
        'list,search,readattr,readextattr,readsecurity',
        'list,readsecurity',
        'search,readsecurity'
      ]) {
        execFileSync('/bin/chmod', ['+a', 'group:staff allow list', bots])
        execFileSync('/bin/chmod', ['+a', `everyone deny ${denied}`, bots])
        warned.mockClear()
        await listed()
        await expect(fs.lstat(bots)).rejects.toThrow('EACCES')
        const s = await terminal(startOf(rex))
        expectGate(s, 'child', rex.home)
        expect(closedTo(s.args).read).toContain(eve.home)
        expect(rightsOf(bots)).toEqual([])
        expect(warned.mock.calls).toContainEqual([
          '[bots] the list of rights of a folder hid itself, and was removed:',
          bots
        ])
      }
    } finally {
      warned.mockRestore()
      execFileSync('/bin/chmod', ['-N', bots])
    }
  })

  /**
   * Start every kind of session of `eve`, each with a list that hides itself on `folder`. Whether it is still there
   * after the last one.
   */
  async function startsWithHidden(
    folder: string,
    eve: Made,
    at: string,
    denied = 'readsecurity'
  ): Promise<boolean> {
    const hide = (): void => {
      execFileSync('/bin/chmod', ['-N', folder])
      execFileSync('/bin/chmod', ['+a', `everyone deny ${denied},delete`, folder])
    }
    const hidden = (): Promise<boolean> =>
      fs.lstat(folder).then(
        () => false,
        () => true
      )
    try {
      hide()
      await listed()
      expect(await hidden()).toBe(true)
      expect(await sessions.childRefusal(eve.id)).toBeNull()
      hide()
      const s = await terminal({ ...startOf(eve), cwd: at })
      expectGate(s, 'child', eve.home)
      expect(startedIn(s)).toBe(at)
      hide()
      expectGate(await routineRun(61), 'read-only', eve.home)
      await runEnds(eve.routine)
      hide()
      const { sessionId } = await call<{ sessionId: string }>('bots:talk', eve.id)
      hide()
      expectGate(await terminal({ claudeSessionId: sessionId, cwd: at }), 'talk', eve.home)
      return await hidden()
    } finally {
      execFileSync('/bin/chmod', ['-N', folder])
    }
  }

  it.runIf(mac)('such a list stays on a shared folder that opens, and stops nothing', async () => {
    await bot({ newRoutines: [] })
    const { eve, at } = await inner()
    const warned = vi.spyOn(console, 'warn')
    try {
      for (const folder of [path.join(at, '.harnu'), path.join(at, '.harnu/bots')])
        expect([folder, await startsWithHidden(folder, eve, at)]).toEqual([folder, true])
      expect(warned.mock.calls.flat().join()).not.toContain('list of rights')
    } finally {
      warned.mockRestore()
    }
  })

  it.runIf(mac).each([
    ['readattr', 'its project'],
    ['readattr,readsecurity', 'its project'],
    ['readattr', 'a project inside it'],
    ['readattr,readsecurity', 'a project inside it']
  ])('but not one that hides the homes below it (%s, in %s)', async (denied, where) => {
    await bot({ newRoutines: [] })
    const [made, project] =
      where === 'its project'
        ? [await bot({ name: 'Ada' }), repo]
        : await inner().then((i) => [i.eve, i.at] as const)
    const warned = vi.spyOn(console, 'warn')
    try {
      for (const name of ['.harnu', '.harnu/bots']) {
        const folder = path.join(project, name)
        warned.mockClear()
        const stays = await startsWithHidden(folder, made, project, denied)
        expect([folder, stays]).toEqual([folder, false])
        expect(warned.mock.calls).toContainEqual([
          '[bots] the list of rights of a folder hid itself, and was removed:',
          folder
        ])
      }
    } finally {
      warned.mockRestore()
    }
  })

  it.runIf(mac)(
    'nor does any other right, or two that hide something together',
    async () => {
      const rex = await bot({ newRoutines: [] })
      const { eve, at } = await inner()
      const looks = ['list', 'search', 'readattr', 'readsecurity']
      const others =
        'readextattr delete delete_child add_file add_subdirectory writeattr writeextattr writesecurity chown'
      const denied = [
        ...looks.flatMap((r, i) => [r, ...looks.slice(i + 1).map((o) => `${r},${o}`)]),
        ...others.split(' ')
      ]
      const stopped: string[] = []
      for (const [made, cwd] of [
        [rex, repo],
        [eve, at]
      ] as const)
        for (const folder of [path.join(cwd, '.harnu'), path.join(cwd, '.harnu/bots')])
          for (const rights of denied) {
            execFileSync('/bin/chmod', ['+a', `everyone deny ${rights}`, folder])
            try {
              const s = await terminal({ ...startOf(made), cwd })
              if (s.command !== '/usr/bin/true') stopped.push(`${folder}: ${rights}`)
            } finally {
              execFileSync('/bin/chmod', ['-N', folder])
            }
          }
      expect(stopped).toEqual([])
    },
    60_000
  )

  it.runIf(mac)('and goes on the way to where a session works: git stops at it', async () => {
    await bot({ newRoutines: [] })
    const { eve, at, between } = await inner()
    for (const folder of [between, at])
      expect([folder, await startsWithHidden(folder, eve, at)]).toEqual([folder, false])
  })

  it.runIf(mac)('but not behind a link that takes the folder’s place', async () => {
    const rex = await bot()
    const [elsewhere, bots] = [path.join(root, 'elsewhere'), path.dirname(rex.home)]
    await fs.mkdir(elsewhere)
    execFileSync('/bin/chmod', ['+a', 'everyone deny delete', elsewhere])
    execFileSync('/bin/chmod', ['+a', 'everyone deny list,readsecurity', bots])
    // The bot swaps the folder after Harnu has seen that it cannot look at it.
    const lstat = fs.lstat.bind(fs)
    const spy = vi.spyOn(fs, 'lstat').mockImplementation((async (at: string, ...o: never[]) => {
      try {
        return await (lstat as (...a: unknown[]) => Promise<unknown>)(at, ...o)
      } catch (e) {
        const swap = String(at).endsWith('/bots') && (e as NodeJS.ErrnoException).code === 'EACCES'
        if (swap && !(await fs.stat(path.join(root, 'aside')).catch(() => null))) {
          execFileSync('/bin/mv', [bots, path.join(root, 'aside')])
          await fs.symlink(elsewhere, bots)
        }
        throw e
      }
    }) as never)
    try {
      expect((await terminal(startOf(rex))).command).not.toBe('/usr/bin/true')
      expect((await fs.readlink(bots)).toString()).toBe(elsewhere)
      expect(rightsOf(elsewhere)).toEqual(['group:everyone deny delete'])
    } finally {
      spy.mockRestore()
      for (const p of [elsewhere, path.join(root, 'aside')]) execFileSync('/bin/chmod', ['-N', p])
    }
  })

  it('a home closed by its own bot stops that bot, and the message names it', async () => {
    const eve = await bot({ name: 'Eve', folder: other(), newRoutines: [] })
    await bot()
    await fs.chmod(eve.home, 0)
    try {
      expectRefused(
        await terminal({ ...startOf(eve), cwd: other() }),
        `Harnu cannot read or create ${eve.home}, so Eve does not run.`
      )
    } finally {
      await fs.chmod(eve.home, 0o755)
    }
  })

  it('a worktree nobody can look at stays closed by its name, and stops nothing', async () => {
    const rex = await bot()
    const trees = path.join(repo, '.claude', 'worktrees')
    git(repo, 'worktree', 'add', '-q', path.join(trees, 'w9'))
    await fs.chmod(trees, 0)
    try {
      const s = await terminal(startOf(rex))
      expectGate(s, 'child', rex.home)
      expect(closedTo(s.args).write).toContain(path.join(trees, 'w9', '.mcp.json'))
    } finally {
      await fs.chmod(trees, 0o755)
    }
  })

  it('links in a bots folder close nothing, and do not make another start longer', async () => {
    await bot({ name: 'Eve', folder: other(), newRoutines: [] })
    const rex = await bot()
    const before = settingsText((await child(rex, uuid(1))).args).length
    await fs.writeFile(path.join(repo, 'bot.md'), 'planted')
    for (let i = 0; i < 300; i++)
      await fs.symlink(repo, path.join(other(), '.harnu/bots', `link-${i}`))
    const s = await child(rex, uuid(2))
    expect(closedTo(s.args).read).not.toContain(repo)
    expect(settingsText(s.args).length).toBe(before)
  })

  it('a home the store names is closed where its link leads too, but never over the bot itself', async () => {
    const eve = await bot({ name: 'Eve', folder: other(), newRoutines: [] })
    const rex = await bot()
    const moved = path.join(root, 'moved')
    await fs.rename(eve.home, moved)
    await fs.symlink(moved, eve.home)
    const read = closedTo((await child(rex, uuid(1))).args).read
    const inside = (p: string): boolean => read.some((d) => p === d || p.startsWith(d + path.sep))
    expect([eve.home, moved].filter((p) => !inside(p))).toEqual([])

    await fs.rm(eve.home)
    await fs.symlink(repo, eve.home)
    const s = await child(rex, uuid(2))
    expectGate(s, 'child', rex.home)
    expect(closedTo(s.args).read).not.toContain(repo)

    // Nor over the worktree a session works in, which its home is not in.
    await fs.rm(eve.home)
    await fs.symlink(worktree, eve.home)
    const { args } = await child(rex, uuid(3), worktree)
    expect(closedTo(args).read).not.toContain(worktree)
    expect(closedTo(args).write).not.toContain(worktree)
  })

  it('a link in the place of a shared folder is not opened: Harnu changes nothing where it leads', async () => {
    const rex = await bot()
    const [elsewhere, bots] = [path.join(root, 'elsewhere'), path.dirname(rex.home)]
    await fs.mkdir(elsewhere)
    await fs.rename(bots, path.join(root, 'moved-bots'))
    await fs.symlink(elsewhere, bots)
    const mac = process.platform === 'darwin'
    const rights = (): string => (mac ? String(execFileSync('ls', ['-lde', elsewhere])) : '')
    if (mac) execFileSync('/bin/chmod', ['+a', 'everyone deny list,search', elsewhere])
    await fs.chmod(elsewhere, 0)
    const before = rights()
    try {
      expect((await terminal(startOf(rex))).command).not.toBe('/usr/bin/true')
      expect((await fs.stat(elsewhere)).mode & 0o777).toBe(0)
      expect(rights()).toBe(before)
    } finally {
      if (mac) execFileSync('/bin/chmod', ['-N', elsewhere])
      await fs.chmod(elsewhere, 0o755)
    }
  })

  it('folders without end in a bots folder stop only the bots of that project, and say where', async () => {
    const eve = await bot({ name: 'Eve', folder: other(), newRoutines: [] })
    await pin(other())
    const rex = await bot()
    const bots = path.dirname(eve.home)
    for (let i = 0; i < 201; i++) await fs.mkdir(path.join(bots, `x${i}`))
    expectRefused(
      await terminal({ ...startOf(eve), cwd: other() }),
      `${bots} has too many folders that are no bot's, so Eve does not run. Delete the ones you do not need.`
    )
    const s = await child(rex, uuid(1))
    expectGate(s, 'child', rex.home)
    expect(closedTo(s.args).read.filter((p) => p.startsWith(other()))).toEqual([bots])
  })
})

describe('too many unknown folders are no failure of a routine', () => {
  it('it waits without a failed run, says why, and goes on by itself once they are gone', async () => {
    const rex = await bot()
    const bots = path.dirname(rex.home)
    const extra = Array.from({ length: 201 }, (_, i) => path.join(bots, `x${i}`))
    for (const p of extra) await fs.mkdir(p)
    const blocked = { key: 'tooManyHomes', params: { bot: 'Rex', path: bots } }
    // More often than the three failures that pause a routine.
    const said = vi.spyOn(console, 'warn')
    for (let i = 1; i <= 4; i++) {
      await beat(61)
      await vi.waitFor(async () => expect((await routineOf()).blocked).toEqual(blocked), 10_000)
      await settled(rex.routine)
    }
    const refused = said.mock.calls.filter(([, , key]) => key === 'tooManyHomes')
    said.mockRestore()
    expect(refused).toHaveLength(4)
    expect(await call('automations:runs', rex.routine)).toEqual([])
    const { paused, failureStreak } = (await routineOf()).perFolder[repo]
    expect([paused, failureStreak ?? 0]).toEqual([undefined, 0])
    expect(h.runs).toEqual([])

    for (const p of extra) await fs.rmdir(p)
    expect((await routineOf()).blocked).toBeUndefined()
    expectGate(await routineRun(61), 'read-only', rex.home)
  }, 60_000)
})

describe('a damaged or lost record protects where its session worked', () => {
  const said = (bot: string): string =>
    `Sessions here cannot be resumed: a session record of ${bot} cannot be read or is gone, so Harnu cannot tell which are its own. Start a new one.`
  const LOST =
    "This session was Rex's, and Harnu's record of it cannot be read or is gone, so it cannot open with the bot's rules protected. Start a new one."
  let plain = ''
  let elsewhere = ''
  beforeEach(async () => {
    // No git repository, so only the record can say that a session worked here.
    plain = path.join(root, 'work', 'plain')
    elsewhere = path.join(root, 'work', 'other')
    await fs.mkdir(path.join(plain, 'src'), { recursive: true })
  })

  type Rec = Record<string, unknown>
  /** The records of a bot: path without the extension, and what the `.json` says. */
  async function records(id: string): Promise<{ base: string; json: Rec }[]> {
    const names = (await fs.readdir(recordsOf(id))).filter((f) => f.endsWith('.json'))
    return Promise.all(
      names.map(async (f) => {
        const at = path.join(recordsOf(id), f)
        return { base: at.replace(/\.json$/, ''), json: JSON.parse(await fs.readFile(at, 'utf8')) }
      })
    )
  }
  const without = ({ folder: _f, name: _n, ...rest }: Rec): Rec => rest
  /** A bot of the plain project with no routine, and a Talk of it. */
  async function talkInPlain(): Promise<Made & { talk: string }> {
    const saved = await call<BotSaved>('bots:save', {
      name: 'Rex',
      home: 'repo',
      folder: plain,
      who: 'Reviews pull requests.',
      connectors: [],
      newRoutines: []
    })
    if (!saved.ok) throw new Error(JSON.stringify(saved))
    const made = { id: saved.row.bot.id, home: saved.row.path, routine: '' }
    const { sessionId } = (await call('bots:talk', made.id)) as { sessionId: string }
    return { ...made, talk: sessionId }
  }
  const ordinary = async (cwd: string): Promise<void> =>
    expect((await resume(uuid(9), { cwd })).command).toBe('/usr/bin/true')

  it.each(['talk', 'child', 'routine'])(
    'the record of a %s keeps the folder it works in, and covers it when the bot is removed',
    async (kind) => {
      const rex = await talkInPlain()
      let id = rex.talk
      if (kind === 'child') {
        const s = await terminal({ cwd: plain, ...startOf(rex) })
        id = value(s.args, '--session-id')!
      }
      if (kind === 'routine') {
        const ready = await sessions.prepareBotSession({
          botId: rex.id,
          kind: 'routine',
          folder: plain,
          sessionId: uuid(5),
          hookSettingsJson: null
        })
        expect(ready.ok).toBe(true)
        id = uuid(5)
      }
      for (const { base, json } of await records(rex.id)) {
        expect(json).toMatchObject({ folder: plain, name: 'Rex' })
        if (json.kind !== kind) {
          await fs.rm(`${base}.json`)
          await fs.rm(`${base}.starts`)
        } else await fs.writeFile(`${base}.starts`, '')
      }
      await call('bots:remove', rex.id)
      await boot()
      expectRefused(await resume(id, { cwd: plain }), said('Rex'))
      expectRefused(await resume(uuid(9), { cwd: path.join(plain, 'src') }), said('Rex'))
      await ordinary(elsewhere)
    },
    30_000
  )

  it('a record from an earlier build stays whole, and damaged it covers every folder when the bot is removed', async () => {
    const rex = await talkInPlain()
    const [{ base, json }] = await records(rex.id)
    await fs.writeFile(`${base}.json`, JSON.stringify(without(json)))
    await boot()
    expectGate(await resume(rex.talk, { cwd: plain }), 'talk', rex.home)
    await fs.writeFile(`${base}.starts`, '')
    expectRefused(await resume(rex.talk, { cwd: plain }), said('Rex'))
    await ordinary(elsewhere) // the bot is there and says where it works
    await call('bots:remove', rex.id)
    await boot()
    for (const cwd of [plain, elsewhere])
      expectRefused(await resume(rex.talk, { cwd }), said('a bot'))
  })

  it('a removed bot’s record whose .json is the damaged file covers every folder, whatever another one says', async () => {
    const rex = await talkInPlain()
    await call('bots:talk', rex.id)
    const [one] = await records(rex.id)
    await fs.writeFile(`${one.base}.json`, '{')
    await call('bots:remove', rex.id)
    for (const restarted of [false, true]) {
      if (restarted) await boot()
      for (const cwd of [plain, elsewhere])
        expectRefused(await resume(uuid(9), { cwd }), said('Rex'))
    }
  })

  it('a damaged record of a bot nothing names is said without an id', async () => {
    const rex = await talkInPlain()
    const [{ base }] = await records(rex.id)
    await fs.writeFile(`${base}.json`, '{')
    await fs.rename(recordsOf(rex.id), recordsOf(uuid(7)))
    await boot()
    const s = await resume(uuid(9), { cwd: elsewhere })
    expectRefused(s, said('a bot'))
    expect(s.args.join('\n')).not.toContain(uuid(7))
  })

  it('a lost session is told its record is gone, not to restart, with the bot removed too', async () => {
    const rex = await talkInPlain()
    await fs.rm(recordsOf(rex.id), { recursive: true })
    for (const removed of [false, true]) {
      if (removed) await call('bots:remove', rex.id)
      for (const s of [
        await resume(rex.talk, { cwd: plain }),
        await terminal({ kind: 'claude-fork', claudeSessionId: rex.talk, cwd: elsewhere })
      ]) {
        expectRefused(s, LOST)
        expect(s.args.join('\n')).not.toContain('Restart Harnu')
      }
      expectRefused(await resume(uuid(9), { cwd: plain }), said('Rex'))
      await ordinary(elsewhere)
    }
  })

  it('a start that cleans its record up is forgotten, also by a resume that read it in between', async () => {
    const rex = await bot()
    const open = fs.open.bind(fs)
    const readFile = fs.readFile.bind(fs)
    let go = (): void => {}
    const cleaned = new Promise<void>((done) => (go = done))
    let late: Promise<unknown> | undefined
    let reads = 0
    // The late look has read the ids, and goes on only after the start has failed.
    const slow = vi.spyOn(fs, 'readFile').mockImplementation((async (...a: never[]) => {
      const text = await (readFile as (...x: never[]) => Promise<string>)(...a)
      if (String(a[0]).endsWith('.starts') && ++reads === 1) await cleaned
      return text
    }) as never)
    const opens = vi.spyOn(fs, 'open').mockImplementation(async (...a) => {
      if (!String(a[0]).endsWith('.json') || a[1] !== 'r') return open(...a)
      late = sessions.resumeOwner(uuid(9), repo)
      await vi.waitFor(() => expect(reads).toBe(1))
      await sessions.resumeOwner(uuid(9), repo) // this one ends before the start fails
      expect(reads).toBe(2)
      throw Object.assign(new Error('EIO'), { code: 'EIO' })
    })
    try {
      expect(((await call('bots:talk', rex.id)) as { ok: boolean }).ok).toBe(false)
      go()
      await late
    } finally {
      slow.mockRestore()
      opens.mockRestore()
    }
    expect((await resume(uuid(9))).command).toBe('/usr/bin/true')
  })

  it.each([
    ['a record', (_d: string, base: string) => fs.writeFile(`${base}.starts`, '')],
    ['its folder, emptied', (d: string) => fs.rm(d, { recursive: true }).then(() => fs.mkdir(d))]
  ])(
    '%s that was damaged before Harnu started is missed when it is deleted',
    async (_n, damage) => {
      const rex = await bot()
      await child(rex, uuid(1))
      const [{ base }] = await records(rex.id)
      await damage(recordsOf(rex.id), base)
      await boot()
      await sessions.seeRecords()
      await fs.rm(recordsOf(rex.id), { recursive: true })
      for (const id of [uuid(1), uuid(9)]) {
        expectRefused(await resume(id), said('Rex'))
        expectRefused(await fork(id), said('Rex'))
      }
      await ordinary(elsewhere)
    }
  )

  type Damaged = [string, (rex: Made) => Promise<unknown>]
  const jsonDamaged = async (rex: Made): Promise<void> => {
    for (const { base } of await records(rex.id)) {
      await fs.writeFile(`${base}.json`, '')
      await fs.writeFile(`${base}.starts`, '')
    }
  }
  const emptied = async (rex: Made): Promise<void> => {
    await fs.rm(recordsOf(rex.id), { recursive: true })
    await fs.mkdir(recordsOf(rex.id))
  }

  it.each<Damaged>([
    ['its records damaged', jsonDamaged],
    ['its folder of records emptied', emptied]
  ])('with %s, a general bot covers a project its routine has left', async (_n, damage) => {
    const rex = await bot({ home: 'general', folder: undefined })
    const run = { botId: rex.id, kind: 'routine', folder: plain, sessionId: uuid(5) } as const
    expect((await sessions.prepareBotSession({ ...run, hookSettingsJson: null })).ok).toBe(true)
    await child(rex, uuid(1), plain)
    await damage(rex)
    for (const restarted of [false, true]) {
      if (restarted) await boot()
      expectRefused(await resume(uuid(1), { cwd: plain }), said('Rex'))
      expectRefused(await resume(uuid(9), { cwd: elsewhere }), said('Rex'))
    }
  })

  /** Where the project of a repo bot no longer tells which folders were its own. */
  const changes: [string, () => Promise<{ project: string; at: string; change: () => unknown }>][] =
    [
      [
        'its project was a worktree that is gone',
        async () => ({
          project: worktree,
          at: repo,
          change: () => git(repo, 'worktree', 'remove', '--force', worktree)
        })
      ],
      [
        'its project was a link that leads elsewhere now',
        async () => {
          const project = path.join(root, 'link')
          await fs.symlink(repo, project)
          return {
            project,
            at: repo,
            change: () => fs.rm(project).then(() => fs.symlink(elsewhere, project))
          }
        }
      ],
      [
        'its project has lost its repository',
        async () => ({
          project: repo,
          at: worktree,
          change: () => fs.rm(path.join(repo, '.git'), { recursive: true })
        })
      ]
    ]
  it.each(changes)(
    'with its records damaged, a repo bot covers its child when %s',
    async (_n, make) => {
      const { project, at, change } = await make()
      const rex = await bot({ folder: project })
      await child(rex, uuid(1), at)
      await jsonDamaged(rex)
      await change()
      await boot()
      expectRefused(await resume(uuid(1), { cwd: at }), said('Rex'))
    }
  )

  it.each([
    ['an empty folder', { folder: '' }],
    ['a relative folder', { folder: 'work/plain' }],
    ['a folder that is no text', { folder: null }],
    ['a relative home', { home: 'plain/.harnu/bots/rex' }]
  ])('a record with %s is a damaged one', async (_n, over) => {
    const rex = await talkInPlain()
    const [{ base, json }] = await records(rex.id)
    await fs.writeFile(`${base}.json`, JSON.stringify({ ...json, ...over }))
    await boot()
    expectRefused(await resume(rex.talk, { cwd: plain }), said('Rex'))
    await fs.writeFile(`${base}.starts`, '')
    await call('bots:remove', rex.id)
    await boot()
    for (const cwd of [plain, elsewhere])
      expectRefused(await resume(rex.talk, { cwd }), 'cannot be read or is gone')
  })

  it.each(['', '  '])('a record with the name “%s” has none', async (name) => {
    const rex = await talkInPlain()
    const [{ base, json }] = await records(rex.id)
    await fs.writeFile(`${base}.json`, JSON.stringify({ ...json, name }))
    await fs.writeFile(`${base}.starts`, '')
    await call('bots:remove', rex.id)
    await boot()
    expectRefused(await resume(rex.talk, { cwd: plain }), said('a bot'))
  })

  it('an id that only a damaged record names is refused at the first look, in any folder', async () => {
    const rex = await bot()
    const s = await child(rex, uuid(1))
    const [{ base }] = await records(rex.id)
    startsNoted(s.args, uuid(2), 'clear')
    await fs.writeFile(`${base}.json`, '{')
    expectRefused(await resume(uuid(2), { cwd: elsewhere }), "This session was Rex's")
    await ordinary(elsewhere)
  })

  it('many lost records of a bot are looked up in git once', async () => {
    const rex = await bot()
    const lookups = async (): Promise<number> => {
      const before = h.files.length
      await sessions.resumeOwner(uuid(9), elsewhere)
      return h.files.slice(before).filter((f) => f[0] === 'git').length
    }
    git(elsewhere, 'init', '-q')
    await child(rex, uuid(1))
    const [{ base, json }] = await records(rex.id)
    const line = await fs.readFile(`${base}.starts`, 'utf8')
    for (let n = 0; n < 40; n++) {
      const recordId = `copy-${n}`
      const at = path.join(recordsOf(rex.id), recordId)
      await fs.writeFile(`${at}.json`, JSON.stringify({ ...json, recordId }))
      await fs.writeFile(`${at}.starts`, line)
    }
    await sessions.seeRecords()
    await fs.rm(recordsOf(rex.id), { recursive: true })
    expect(await lookups()).toBeLessThanOrEqual(6)
  })
})
