/**
 * Automations P8 S-3: which session is a bot's, and that none starts, resumes or forks without the gate.
 *
 * The app's own code runs: the bots and their routines are saved through `bots:save`, a terminal starts
 * through `pty:create`, a routine through the engine. Only the edges are replaced: the terminal and child
 * processes (their command lines are what is judged), the `claude` binary, and the sandbox check.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { BotSaved } from '../../src/main/bots/ipc'
import type { BotColumn } from '../../src/main/bots/gate-core'
import type { SandboxCheck } from '../../src/main/bots/sandbox-probe'
import { mkRealTmp } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>
type Spawned = { command: string; args: string[]; cwd?: string }

const h = vi.hoisted(() => ({
  userDataDir: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>(),
  terminals: [] as Spawned[],
  runs: [] as Spawned[],
  children: [] as EventEmitter[],
  sandbox: { ok: true } as unknown,
  boot: {} as Record<string, unknown>,
  copied: [] as string[]
}))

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
  spawn: (command: string, args: string[], opts: { cwd?: string }): unknown => {
    h.terminals.push({ command, args: [...args], cwd: opts.cwd })
    const nothing = (): void => {}
    return {
      pid: 4242,
      onData: nothing,
      onExit: nothing,
      write: nothing,
      resize: nothing,
      kill: nothing,
      pause: nothing,
      resume: nothing
    }
  }
}))
vi.mock('../../src/main/spawn-runner', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnChild: (command: string, args: string[], opts: { cwd?: string }): unknown => {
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
}))
vi.mock('../../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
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
  checkSandbox: async (): Promise<unknown> => h.sandbox
}))

const realHome = process.env.HOME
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
  h.runs = []
  h.children = []
  shell = await import('../../src/main/scheduler-shell')
  sessions = await import('../../src/main/bots/bot-sessions')
  const pty = await import('../../src/main/pty')
  const { registerBotsIpc } = await import('../../src/main/bots/ipc')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerBotsIpc(() => null)
  registerAutomationsIpc(() => null)
  pty.setMcpArgsProvider(() => ['--mcp-config', '/data/harnu.mcp.json'])
  pty.registerPtyHandlers(() => null)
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
  h.boot = {}
  h.copied = []
  await fs.mkdir(h.userDataDir)
  await fs.mkdir(repo, { recursive: true })
  await fs.mkdir(path.join(root, 'work', 'other'))
  git(repo, 'init', '-q')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'x')
  git(repo, 'worktree', 'add', '-q', worktree)
  process.env.HOME = root
  await boot()
}, 60_000)

afterEach(() => {
  stop?.()
  stop = null
  vi.useRealTimers()
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

interface Made {
  id: string
  home: string
  routine: string
}
async function bot(
  over: Record<string, unknown> = {},
  routine: Record<string, unknown> = {}
): Promise<Made> {
  const saved = await call<BotSaved>('bots:save', {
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
  })
  if (!saved.ok) throw new Error(JSON.stringify(saved))
  return { id: saved.row.bot.id, home: saved.row.path, routine: saved.row.routines[0] }
}

const uuid = (n: number): string => `${String(n).repeat(8)}-1111-4111-8111-111111111111`
const recordsOf = (id: string): string => path.join(h.userDataDir, 'bot-sessions', id)

/** What the gate's own hook does when a session starts: append what Claude Code gives it on stdin. */
function startsNoted(argv: string[], sessionId: string, source: string): void {
  const settings = JSON.parse(argv[argv.indexOf('--settings') + 1]) as {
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
  (JSON.parse(value(argv, '--settings')!) as { permissions: { deny: string[] } }).permissions.deny

/** The whole gate of `column`, read off the command line, and nothing that could loosen it. */
function expectGate(s: Spawned, column: BotColumn, home: string): void {
  expect(s.command).toBe('/usr/bin/claude')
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
/** Nothing of Claude started: the terminal prints `text` and ends. */
function expectRefused(s: Spawned, text: string): void {
  expect(s.command).not.toBe('/usr/bin/claude')
  expect(s.args.join('\n')).toContain(text)
}

/** Start a child the way `create_session` does: a note, then the window's spawn. */
async function child(made: Made, sessionId: string, cwd = repo): Promise<Spawned> {
  sessions.noteBotChild({ botId: made.id, folder: cwd })
  const s = await terminal({ cwd, agentControlled: true, spawnedBy: 'agent' })
  startsNoted(s.args, sessionId, 'startup')
  return s
}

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
async function runEnds(): Promise<void> {
  const child = h.children.at(-1) as EventEmitter & { stdout: EventEmitter }
  child.stdout.emit('data', JSON.stringify({ type: 'result', result: 'result: nothing' }))
  child.emit('exit', 0)
  await vi.waitFor(async () => expect((await routineOf()).projects[0].running).toBe(false))
}
interface RoutineView {
  id: string
  perFolder: Record<string, { paused?: { why: string; since: number }; failureStreak: number }>
  projects: { running: boolean }[]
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
  'Sessions here cannot be resumed: a session record of Rex cannot be read, so Harnu cannot tell which are its own. Start a new one.'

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

  it('a child of a marked card, told by its boot prompt, has it too', async () => {
    const rex = await bot()
    sessions.noteBotChild({ botId: rex.id, prompt: 'Do T12.\n' })
    const s = await terminal({
      cwd: worktree,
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
    sessions.noteBotChild({ botId: rex.id, folder: repo })
    const s = await terminal({ agentControlled: true, spawnedBy: 'agent' })
    expectGate(await resume(value(s.args, '--session-id')!), 'child', rex.home)
  })

  it('a child whose folder the window spells through a link is still the child', async () => {
    const rex = await bot()
    const link = path.join(root, 'link')
    await fs.symlink(repo, link)
    sessions.noteBotChild({ botId: rex.id, folder: repo })
    const s = await terminal({ cwd: link, agentControlled: true, spawnedBy: 'agent' })
    expectGate(s, 'child', rex.home)
  })

  it('a slow spawn, and a second one of the same row, are still the child', async () => {
    const rex = await bot()
    const note = sessions.noteBotChild({ botId: rex.id, folder: repo })
    note.bind('synthetic-slow')
    // Its row says so, whatever else has started in the folder meanwhile.
    expect((await terminal({ agentControlled: true, spawnedBy: 'agent' })).args).not.toContain(
      '--strict-mcp-config'
    )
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
      expect((await resume(uuid(9), { cwd: elsewhere })).command).toBe('/usr/bin/claude')
      expect((await terminal({})).command).toBe('/usr/bin/claude')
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

  it('a routine has it with the Hook Bridge down, and its own launch options do not take it off', async () => {
    const rex = await bot({}, { mode: 'act', systemPrompt: 'Be brief.', model: 'opus' })
    h.boot = { settings: '/evil/settings.json', addDirs: ['/evil'], permissionMode: 'plan' }
    const s = await routineRun()
    expectGate(s, 'make-changes', rex.home)
    expect(s.args.join(' ')).not.toContain('evil')
    expect(value(s.args, '--model')).toBe('opus')
    expect(value(s.args, '--system-prompt')).toBe('Be brief.')
  })

  it('a routine whose final command line lacks it starts nothing, and its row says so', async () => {
    const rex = await bot({}, { model: '--dangerously-skip-permissions' })
    await expectRowSays(rex.routine, 'gateLost', { bot: 'Rex' })
  })

  it('a final command line without the whole gate starts nothing, and says so', async () => {
    const rex = await bot()
    // A model that is a flag: the one thing the operator's options still carry into the line.
    h.boot = { model: '--dangerously-skip-permissions' }
    sessions.noteBotChild({ botId: rex.id, folder: repo })
    expectRefused(
      await terminal({ agentControlled: true, spawnedBy: 'agent' }),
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
    sessions.noteBotChild({ botId: rex.id, folder: repo })
    expectRefused(
      await terminal({ agentControlled: true, spawnedBy: 'agent' }),
      'Its bot was removed, so it does not run.'
    )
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
    expectRefused(s, 'bubblewrap is installed, but this system does not let it start.')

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
        dispatch: async (command: string, p: { folderPath: string; prompt: string }) => {
          if (command === 'roadmap.bootLabels') return { labels: LABELS }
          if (command !== 'session.dispatchCard') return {}
          const spawned = await terminal({
            cwd: p.folderPath,
            spawnedBy: 'agent',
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
    expect(s.command).toBe('/usr/bin/claude')
    expect(s.args).not.toContain('--strict-mcp-config')
  }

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
    type Plan = { ok: boolean; mode: string; prompt: string }
    const plan = (): Promise<Plan> =>
      call<Plan>('roadmap:planDispatch', { folder: repo, slug, labels: LABELS })
    const press = (prompt: string): Promise<Spawned> =>
      terminal({ spawnedBy: 'agent', bootOverride: { prePrompt: prompt } })

    const first = await plan()
    expect(first).toMatchObject({ ok: true, mode: 'confirm' })
    // A window that never says the operator confirmed gets the child.
    expectGate(await press(first.prompt), 'child', rex.home)

    const second = await plan()
    await call('roadmap:confirmDispatch', { folder: repo, slug, prompt: second.prompt })
    ordinary(await press(second.prompt))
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
          dispatch: async (command: string) => {
            if (command !== 'session.create') return {}
            spawned = await terminal({
              cwd: worktree,
              agentControlled: true,
              spawnedBy: 'agent',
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
