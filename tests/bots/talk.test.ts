/**
 * Automations P8 S-4: Talk (spec AC-16 and AC-17). The operator opens a session with a bot through
 * `bots:talk`; it knows what a routine of the bot knows, and no way to open, reopen, wake or fork it starts
 * it without the gate.
 *
 * The app's own code runs on both sides: the window's stores open the row and decide what to spawn, and
 * main starts it through `pty:create`. Only the edges are replaced, as in `bot-sessions.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { promises as fs, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import type { BotSaved, BotTalk } from '../../src/main/bots/ipc'
import type { BotColumn } from '../../src/main/bots/gate-core'
import type { SandboxCheck } from '../../src/main/bots/sandbox-probe'
import type { FolderEntry } from '../../src/preload'
import { resolveSpawnSpec } from '../../src/renderer/src/components/spawn-spec'
import { useBotsStore } from '../../src/renderer/src/stores/bots'
import { useSessionsStore, type Folder } from '../../src/renderer/src/stores/sessions'
import { useUiStore } from '../../src/renderer/src/stores/ui'
import { fakeApi } from '../helpers/tab-shell-env'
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
  /** Ids of the terminals, as the window gets them. */
  ptys: [] as string[]
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  clipboard: {},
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
    const [command, ...args] = first === '/usr/bin/env' ? all.slice(1) : [first, ...all]
    h.terminals.push({ command, args, cwd: opts.cwd })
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
  resolveClaudePath: async (): Promise<string> => '/usr/bin/true'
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
  checkSandbox: async (): Promise<unknown> => h.sandbox,
  checkCurl: async (): Promise<unknown> => ({ ok: true })
}))

const realHome = process.env.HOME
let root = ''
let repo = ''
let worktree = ''
let stop: (() => void) | null = null
type Shell = typeof import('../../src/main/scheduler-shell')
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
  h.ptys = []
  shell = await import('../../src/main/scheduler-shell')
  const pty = await import('../../src/main/pty')
  const { registerBotsIpc } = await import('../../src/main/bots/ipc')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerBotsIpc(() => null)
  registerAutomationsIpc(() => null)
  pty.setMcpArgsProvider(() => ['--mcp-config', '/data/harnu.mcp.json'])
  pty.registerPtyHandlers(
    () => ({ isDestroyed: () => false, webContents: { send: toWindow } }) as never
  )
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
  await shell.listWorkersForAgent() // waits for the boot to finish
}

beforeEach(async () => {
  root = mkRealTmp('harnu-bot-talk-')
  h.userDataDir = path.join(root, 'data')
  repo = path.join(root, 'work', 'portal')
  worktree = path.join(root, 'work', 'portal-w1')
  h.sandbox = { ok: true } satisfies SandboxCheck
  h.boot = {}
  disk = []
  pinned = []
  hidden = []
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
  h.ptys.push(
    await call<string>('pty:create', {
      cwd: repo,
      cols: 80,
      rows: 24,
      kind: 'claude-new',
      sessionKey: `synthetic-${++key}`,
      ...opts
    })
  )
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
/** Nothing of Claude started: the terminal prints `text` and ends. */
function expectRefused(s: Spawned, text: string): void {
  expect(s.command).not.toBe('/usr/bin/true')
  expect(s.args.join('\n')).toContain(text)
}

/** Look at the clock, `minutes` later. */
async function beat(minutes = 0): Promise<void> {
  if (minutes > 0) {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })
  }
  await shell.runEngine('beat')
}
// ---- The window ------------------------------------------------------------------------------

/** What is on disk under `~/.claude/projects`, by folder. */
let disk: FolderEntry[] = []
let pinned: { path: string; alias: string }[] = []
let hidden: string[] = []
let changed: (() => void)[] = []
let readOnly: ((n: unknown) => void)[] = []
/** What main sends while a terminal starts. */
function toWindow(channel: string, payload: unknown): void {
  if (channel === 'bots:readOnly') for (const cb of readOnly) cb(payload)
}
type Landed = { slug: string; sessionId: string }
/** Main says a transcript is on disk. */
const landed = (e: Landed): void => landings.forEach((cb) => cb(e))
let landings: ((e: Landed) => void)[] = []

/** Longer than the window waits before it reads its folders again. */
const quiet = (): Promise<void> => new Promise((done) => setTimeout(done, 400))

/** The window's stores over this main process, as after a start or a reload of the window. */
async function openWindow(): Promise<void> {
  setActivePinia(createPinia())
  changed = []
  readOnly = []
  landings = []
  const lists = (): unknown => ({ projects: [...pinned], hiddenPaths: [...hidden] })
  const api = fakeApi({
    foldersLoad: async () => structuredClone(disk),
    userProjectsList: async () => lists(),
    userProjectsAdd: async (p: { path: string; alias: string }) => void pinned.push(p),
    userProjectsUnhide: async (p: string) => {
      hidden = hidden.filter((x) => x !== p)
      return lists()
    },
    orchestratorListArmed: async () => [],
    sessionArchiveGet: async () => ({ ids: [], legacyImported: true }),
    approvalsList: async () => [],
    probeGit: async () => [],
    ptyHostState: async () => ({ notices: [], recovered: 0 }),
    botsList: () => call('bots:list'),
    botsTalk: (id: string) => call('bots:talk', id),
    onSessionAdded: (cb: (e: Landed) => void) => {
      landings.push(cb)
      return () => {}
    },
    onBotReadOnly: (cb: (n: unknown) => void) => {
      readOnly.push(cb)
      return () => {}
    },
    onBotsChanged: (cb: () => void) => {
      changed.push(cb)
      return () => {}
    }
  })
  ;(globalThis as unknown as { window: unknown }).window = { api }
  await useSessionsStore().init()
  await quiet()
}
afterEach(async () => {
  // A reload still on its way would make this window's stores the active ones again in the next test.
  await quiet()
  useSessionsStore().$dispose()
  delete (globalThis as unknown as { window?: unknown }).window
})
/** Main says the store of bots changed, and the window has read it. */
async function botsChanged(): Promise<void> {
  for (const cb of changed) cb()
  await quiet()
}

/** What the sidebar lists, by the name on the row. */
const listed = (): Folder[] =>
  useSessionsStore().visibleFolders.flatMap((n) => ('folders' in n ? n.folders : [n]))
const sidebar = (): Record<string, string> =>
  Object.fromEntries(listed().map((f) => [f.path, f.alias]))
const rowsIn = (folder: string): string[] =>
  listed()
    .filter((f) => f.path === folder)
    .flatMap((f) => useSessionsStore().sidebarSessionRows(f).rows)
    .map((r) => r.session.sessionId)
const toasts = (): string[] =>
  useUiStore().toasts.map((t) => [t.kind, t.title, t.description].filter(Boolean).join(' | '))

/** Start the row the operator is looking at, as its terminal does. */
async function startSelected(): Promise<Spawned> {
  const id = useSessionsStore().selectedId!
  const row = useSessionsStore().allSessions.find((s) => s.sessionId === id)
  const { kind, claudeSessionId, spawnedBy } = resolveSpawnSpec(row, id)
  return terminal({ kind, claudeSessionId, spawnedBy, cwd: row!.projectPath, sessionKey: id })
}
/** Talk to the bot: the row its session opens in, and what was started. */
async function talkTo(id: string): Promise<{ row: string; spawned: Spawned; sessionId: string }> {
  const row = await useBotsStore().talk(id)
  expect(row).toBeTruthy()
  expect(useSessionsStore().selectedId).toBe(row)
  const spawned = await startSelected()
  return { row: row!, spawned, sessionId: value(spawned.args, '--session-id')! }
}
/** What stands in the terminal started last. */
const printed = async (): Promise<string> =>
  (await call<{ data: string }>('pty:replay', h.ptys.at(-1))).data

const generalBot = (over: Record<string, unknown> = {}): Promise<Made> =>
  bot({ name: 'Ada', home: 'general', folder: undefined, who: 'Plans my day.', ...over })
const NO_SANDBOX = { ok: false, why: 'missing' } satisfies SandboxCheck
const READ_ONLY =
  'Rex is read only here, because this computer cannot protect its rules while it runs commands.'
const recordFiles = async (id: string): Promise<string[]> =>
  (await fs.readdir(recordsOf(id)).catch(() => [])).filter((f) => f.endsWith('.json'))

describe('opens with the context', () => {
  it('in a repo bot’s project or a general bot’s home, with what its routines know, in the sidebar', async () => {
    const rex = await bot()
    const ada = await generalBot()
    for (const made of [rex, ada])
      await fs.writeFile(path.join(made.home, 'memory', 'MEMORY.md'), `- ${made.id} likes tea\n`)
    await openWindow()
    await beat()
    await vi.waitFor(() => expect(h.runs.length).toBe(2), 10_000)

    for (const [made, folder, name] of [
      [rex, repo, 'portal'],
      [ada, ada.home, 'Ada']
    ] as const) {
      const { row, spawned } = await talkTo(made.id)
      expectGate(spawned, 'talk', made.home)
      const at = execFileSync('/bin/pwd', ['-P'], { cwd: spawned.cwd, encoding: 'utf8' })
      expect(at.trimEnd()).toBe(folder)
      const routine = h.runs.find((r) => r.args.join(' ').includes(`${made.id} likes tea`))!
      const told = value(spawned.args, '--append-system-prompt')!
      expect(told).toContain(`${made.id} likes tea`)
      expect(told).toContain('review the queue')
      // The same context: a run only adds what a run is asked to end with.
      expect(routine.args.some((a) => a.includes(told))).toBe(true)
      expect(sidebar()[folder]).toBe(name)
      expect(rowsIn(folder)).toContain(row)
      expect(toasts()).toEqual([])
    }
  })

  it('is an ordinary row: once its transcript is there it is that session, and wakes as it', async () => {
    const rex = await bot()
    disk = [{ path: repo, alias: 'portal', sessions: [] }]
    await openWindow()
    const { row, sessionId } = await talkTo(rex.id)
    // A reload of the list keeps the row until then, and another session's transcript does not take it.
    await useSessionsStore().reloadModel()
    const slug = repo.replace(/[^a-zA-Z0-9]/g, '-')
    landed({ slug, sessionId: uuid(8) })
    expect(rowsIn(repo)).toContain(row)
    expect(useSessionsStore().selectedId).toBe(row)

    landed({ slug, sessionId })
    expect(rowsIn(repo)).toContain(sessionId)
    expect(rowsIn(repo)).not.toContain(row)
    expect(useSessionsStore().selectedId).toBe(sessionId)
    // Its tab again after a restart, a parked row, or a pane that shows it: each is a resume.
    const woken = await startSelected()
    expect(woken.args.slice(0, 2)).toEqual(['--resume', sessionId])
    expectGate(woken, 'talk', rex.home)
    expectGate(await resume(sessionId, { sessionKey: undefined }), 'talk', rex.home)
  })

  it('a second Talk is a session of its own, and “New session” never reuses a Talk', async () => {
    const rex = await bot()
    pinned = [{ path: repo, alias: 'portal' }]
    await openWindow()
    const one = await talkTo(rex.id)
    const two = await talkTo(rex.id)
    expect(two.row).not.toBe(one.row)
    expect(two.sessionId).not.toBe(one.sessionId)
    for (const s of [one, two]) expectGate(s.spawned, 'talk', rex.home)
    expect(await recordFiles(rex.id)).toHaveLength(2)

    const plain = useSessionsStore().createNewSession(repo)
    expect([one.row, two.row]).not.toContain(plain)
    const s = await startSelected()
    expect(s.args).not.toContain('--strict-mcp-config')
    expect(s.args).toContain('/data/harnu.mcp.json')
  })

  it('two presses while it opens are one Talk', async () => {
    const rex = await bot()
    await openWindow()
    const rows = await Promise.all([1, 2].map(() => useBotsStore().talk(rex.id)))
    expect(rows.filter(Boolean)).toHaveLength(1)
    expect(await recordFiles(rex.id)).toHaveLength(1)
  })

  it('a project Harnu does not list, or one the operator hid, comes back to the sidebar', async () => {
    const rex = await bot()
    await openWindow()
    expect(sidebar()).toEqual({})
    await talkTo(rex.id)
    await useSessionsStore().reloadModel()
    expect(sidebar()).toEqual({ [repo]: 'portal' })

    hidden = [repo]
    await openWindow()
    expect(sidebar()).toEqual({})
    const { row } = await talkTo(rex.id)
    expect(rowsIn(repo)).toContain(row)
  })

  it('the home of a general bot is listed under its present name, not pinned, while the bot is there', async () => {
    const ada = await generalBot()
    const rex = await bot()
    await openWindow()
    await botsChanged()
    expect(sidebar()).toEqual({ [ada.home]: 'Ada' })
    expect(useSessionsStore().findFolderByPath(ada.home)!.pinned).toBe(false)
    expect(pinned).toEqual([])

    const { row } = await talkTo(ada.id)
    await call('bots:save', {
      id: ada.id,
      name: 'Grace',
      home: 'general',
      connectors: [],
      newRoutines: []
    })
    await botsChanged()
    expect(sidebar()).toEqual({ [ada.home]: 'Grace' })
    expect(rowsIn(ada.home)).toContain(row)

    // Its session still runs, so its row stays until it is closed.
    await call('bots:remove', ada.id)
    await botsChanged()
    expect(rowsIn(ada.home)).toContain(row)
    useSessionsStore().closeSession(row)
    await useSessionsStore().reloadModel()
    expect(sidebar()).toEqual({})
    expect(rex.home).toContain(repo)
  })
})

/**
 * For a test that starts five sessions or more, each with several programs of git and a shell: about a second on a
 * Mac, up to two on a CI runner, and ten once, when that runner stalled.
 */
const MANY_STARTS = 30_000

describe('carries the gate', () => {
  it(
    'at its start, on a resume, in a fork, after /clear and after a restart of Harnu',
    async () => {
      for (const made of [await bot(), await generalBot()]) {
        const { ok, folder, sessionId } = (await call('bots:talk', made.id)) as BotTalk
        expect(ok).toBe(true)
        const at = { cwd: folder }
        const s = await terminal({ ...at, claudeSessionId: sessionId })
        expectGate(s, 'talk', made.home)
        expect(value(s.args, '--session-id')).toBe(sessionId)
        expect(await recordFiles(made.id)).toHaveLength(1)
        startsNoted(s.args, uuid(1), 'clear')

        expectGate(await resume(sessionId, at), 'talk', made.home)
        expectGate(await resume(uuid(1), at), 'talk', made.home)
        const forked = await terminal({ ...at, kind: 'claude-fork', claudeSessionId: sessionId })
        expectGate(forked, 'talk', made.home)
        const fork = value(forked.args, '--session-id')!
        await boot()
        for (const id of [sessionId, uuid(1), fork])
          expectGate(await resume(id, at), 'talk', made.home)
        await fs.rm(recordsOf(made.id), { recursive: true })
      }
    },
    MANY_STARTS
  )

  it(
    'the sandbox is checked at the start and at each resume: without one it is read only, and says so',
    async () => {
      // On Linux it says what to install too, which the next test covers.
      const was = process.platform
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      onTestFinished(() => void Object.defineProperty(process, 'platform', { value: was }))
      const rex = await bot()
      await openWindow()
      h.sandbox = NO_SANDBOX
      const { spawned, sessionId } = await talkTo(rex.id)
      expectGate(spawned, 'talk-no-sandbox', rex.home)
      expect(toasts()).toEqual([`warning | ${READ_ONLY}`])
      expect((await printed()).split('\n')[0]).toContain(READ_ONLY)

      // Between the press and the start, and between one start and the next, the computer can change.
      h.sandbox = { ok: true }
      expectGate(await resume(sessionId), 'talk', rex.home)
      expect(await printed()).toBe('')
      useUiStore().toasts.splice(0)
      h.sandbox = NO_SANDBOX
      expectGate(await resume(sessionId), 'talk-no-sandbox', rex.home)
      expect((await printed()).split('\n')[0]).toContain(READ_ONLY)
      // Claude's own screen covers that line, so the window says it at each start too.
      expect(toasts()).toEqual([`warning | ${READ_ONLY}`])
      useUiStore().toasts.splice(0)
      const forked = await fork(sessionId)
      expectGate(forked, 'talk-no-sandbox', rex.home)
      expect(await printed()).toContain(READ_ONLY)
      expect(toasts()).toEqual([`warning | ${READ_ONLY}`])
      useUiStore().toasts.splice(0)

      h.sandbox = { ok: true }
      const talk = (await call('bots:talk', rex.id)) as BotTalk
      expect(talk).not.toHaveProperty('notice')
      h.sandbox = NO_SANDBOX
      const late = await terminal({ claudeSessionId: talk.sessionId })
      expectGate(late, 'talk-no-sandbox', rex.home)
      expect(await printed()).toContain(READ_ONLY)
      expect(toasts()).toEqual([`warning | ${READ_ONLY}`])
    },
    MANY_STARTS
  )

  it('on Linux it also says what to install', async () => {
    const rex = await bot()
    await openWindow()
    h.sandbox = { ok: false, why: 'missing', command: 'sudo apt install bubblewrap socat' }
    const was = process.platform
    Object.defineProperty(process, 'platform', { value: 'linux' })
    try {
      await talkTo(rex.id)
      const install = 'Install what is missing: sudo apt install bubblewrap socat'
      expect(toasts()).toEqual([`warning | ${READ_ONLY} | ${install}`])
      expect(await printed()).toContain(install)
    } finally {
      Object.defineProperty(process, 'platform', { value: was })
    }
  })

  it('a bot that is blocked opens nothing, leaves no record, and the operator sees why', async () => {
    const rex = await bot()
    await openWindow()
    const rules = path.join(rex.home, 'bot.md')
    const store = path.join(h.userDataDir, 'automations.json')
    const refusedWith = async (text: string): Promise<void> => {
      useUiStore().toasts.splice(0)
      expect(await useBotsStore().talk(rex.id)).toBeNull()
      expect(toasts()).toEqual([`danger | ${text}`])
      expect(useSessionsStore().allSessions).toEqual([])
      expect(await recordFiles(rex.id)).toEqual([])
      expect(h.terminals).toEqual([])
    }

    await fs.rename(rules, `${rules}.was`)
    await refusedWith(
      `${rules} is missing, so Rex does not run. Save its instructions to create it again.`
    )
    await fs.rename(`${rules}.was`, rules)

    await fs.rename(rex.home, `${rex.home}-was`)
    await fs.symlink(`${rex.home}-was`, rex.home)
    await refusedWith(`${rex.home} is a link to another place, so Rex does not run.`)
    await fs.rm(rex.home)
    await fs.rename(`${rex.home}-was`, rex.home)

    // The record cannot be written.
    await fs.writeFile(path.join(h.userDataDir, 'bot-sessions'), 'in the way')
    await refusedWith(
      `Harnu cannot read or create ${path.join(h.userDataDir, 'bot-sessions')}, so Rex does not run.`
    )
    await fs.rm(path.join(h.userDataDir, 'bot-sessions'))

    h.sandbox = { ok: false, why: 'windows' }
    await refusedWith(
      'Rex is paused: this computer cannot protect the rules of Rex while it runs commands'
    )
    h.sandbox = { ok: true }

    const was = await fs.readFile(store, 'utf8')
    stop?.()
    await fs.writeFile(store, '{ not json')
    await boot()
    await refusedWith('Harnu could not read its automations, so bots do not start.')
    stop?.()
    await fs.writeFile(store, was)
    await boot()
    await call('bots:remove', rex.id)
    await refusedWith('Its bot was removed, so it does not run.')
  })

  it('a Talk whose record went missing before it started does not start as an ordinary session', async () => {
    const rex = await bot()
    const lost = 'Rex did not start, because the protection of its rules was not in place.'
    for (const spoil of [
      (f: string) => fs.rm(f),
      (f: string) => fs.writeFile(f, '{'),
      (f: string) => fs.writeFile(f.replace(/json$/, 'starts'), 'nothing')
    ]) {
      const talk = (await call('bots:talk', rex.id)) as BotTalk
      const [file] = await recordFiles(rex.id)
      await spoil(path.join(recordsOf(rex.id), file))
      expectRefused(await terminal({ claudeSessionId: talk.sessionId }), lost)
      await fs.rm(recordsOf(rex.id), { recursive: true })
    }
  })

  it('one whose record is emptied or deleted does not come back as an ordinary session', async () => {
    const rex = await bot()
    const talk = (await call('bots:talk', rex.id)) as BotTalk
    expectGate(await terminal({ claudeSessionId: talk.sessionId }), 'talk', rex.home)
    const [file] = await recordFiles(rex.id)
    await fs.writeFile(path.join(recordsOf(rex.id), file.replace(/json$/, 'starts')), '')
    const blocked = 'a session record of Rex cannot be read'
    expectRefused(await resume(talk.sessionId), blocked)
    expectRefused(await fork(talk.sessionId), blocked)
    await fs.rm(recordsOf(rex.id), { recursive: true })
    const lost = "This session was Rex's, and Harnu's record of it cannot be read or is gone"
    expectRefused(await resume(talk.sessionId), lost)
    expectRefused(await fork(talk.sessionId), lost)
  })

  it('blocked between the press and the start, it does not start', async () => {
    const rex = await bot()
    const talk = (await call('bots:talk', rex.id)) as BotTalk
    await fs.rm(path.join(rex.home, 'bot.md'))
    expectRefused(await terminal({ claudeSessionId: talk.sessionId }), 'is missing, so Rex')
  })

  it('it takes no credential that waits in the folder for another session', async () => {
    const rex = await bot()
    const { registerPendingSpawn, takePendingSpawn } = await import('../../src/main/mcp/scope')
    registerPendingSpawn(repo, {
      role: 'worker',
      missionId: 'mnt-00000000',
      stepId: 'stp-1'
    } as never)
    const talk = (await call('bots:talk', rex.id)) as BotTalk
    const s = await terminal({ claudeSessionId: talk.sessionId, spawnedBy: 'operator' })
    expectGate(s, 'talk', rex.home)
    expect(s.args.join(' ')).not.toContain('mnt-00000000')
    expect(takePendingSpawn(repo)).toMatchObject({ stepId: 'stp-1' })
  })

  it('an id that is no Talk’s starts as it always did, with a record that cannot be read too', async () => {
    const plain = (await terminal({ claudeSessionId: uuid(7) })).args
    const rex = await bot()
    await call('bots:talk', rex.id)
    const [file] = await recordFiles(rex.id)
    for (const spoil of [false, true]) {
      if (spoil) await fs.writeFile(path.join(recordsOf(rex.id), file), '{')
      expect((await terminal({ claudeSessionId: uuid(7) })).args).toEqual(plain)
      expect(await printed()).toBe('')
    }
  })
})
