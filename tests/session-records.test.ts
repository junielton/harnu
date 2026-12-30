/**
 * Memory chapter 6, A-S-1 (AC-2, card BUG-390): who started a session is stored, so a restart never
 * turns an agent's session into the operator's. Drives the real `pty:create` handler, as
 * `pty-spawn-mcp-withholding.test.ts` does: only electron, node-pty and the environment probes are
 * stubbed.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'
import { encodePathToSlug } from '../src/shared/claude-slug'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  spawns: [] as Array<{ args: string[]; env: Record<string, string> }>,
  /** What the operator's boot config adds to the argv. */
  boot: [] as string[],
  userDataDir: ''
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    }
  }
}))

vi.mock('node-pty', () => ({
  spawn: (_command: string, args: string[], opts: { env: Record<string, string> }): unknown => {
    h.spawns.push({ args: [...args], env: { ...opts.env } })
    return {
      pid: 4242,
      onData: (): void => {},
      onExit: (): void => {},
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {}
    }
  }
}))

vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
}))
// The operator's own boot config bypasses permissions: the downgrade has something to strip.
vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudeBootArgs: async (
    _cwd: string | undefined,
    base: string[]
  ): Promise<{ args: string[]; env: Record<string, string> }> => ({
    args: [...base, '--dangerously-skip-permissions', ...h.boot],
    env: {}
  }),
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({
    dangerouslySkipPermissions: true
  })
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUserProjectAutoOrganize: async (): Promise<boolean> => false,
  getUserProjectOrchestratorDefault: async (): Promise<boolean> => false
}))
vi.mock('../src/main/orchestrator-guard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isArmed: async (): Promise<boolean> => false,
  arm: async (): Promise<void> => {},
  shouldArmAtSpawn: (): boolean => false
}))
vi.mock('../src/main/extensions/extensions-loader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModeContract: async (): Promise<string> => ''
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))

useFakeHome()

const MCP_CONFIG = '/tmp/harnu-test/mcp-config.json'
const BYPASS = '--dangerously-skip-permissions'
let cwd: string
let storeDir: string
let pty: typeof import('../src/main/pty')
let records: typeof import('../src/main/session-records')

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-rec-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-rec-cwd-'))
  process.env.HARNU_BOOT_HOOK = '1' // what `index.ts` sets on Harnu's own process
  pty = await import('../src/main/pty')
  records = await import('../src/main/session-records')
  const { buildHookSettingsBlobJson } = await import('../src/main/hook-settings-blob')
  pty.setMcpArgsProvider(() => ['--mcp-config', MCP_CONFIG])
  pty.setHookSettingsProvider((opts) => buildHookSettingsBlobJson(4999, 'tok', opts))
  pty.registerPtyHandlers(() => null)
})

beforeEach(async () => {
  h.boot = []
  storeDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-rec-store-'))
  records.resetSessionRecordsForTest()
  await records.configureSessionRecords(storeDir)
})

afterEach(async () => {
  await records.sessionRecordsSettled()
})

async function create(opts: Record<string, unknown>): Promise<{
  id: string
  args: string[]
  env: Record<string, string>
}> {
  const before = h.spawns.length
  const id = (await h.handlers.get('pty:create')!(
    {},
    { cwd, cols: 80, rows: 24, kind: 'claude-new', ...opts }
  )) as string
  expect(h.spawns.length).toBe(before + 1)
  return { id, ...h.spawns[h.spawns.length - 1] }
}

/** The role tag of the session's boot hook. */
function roleOf(args: string[]): string {
  const blob = args[args.indexOf('--settings') + 1]
  const command = String(JSON.parse(blob).hooks.SessionStart[0].hooks[0].command)
  return /\/SessionStart\/([a-z]+)/.exec(command)![1]
}

const sidOf = (args: string[]): string => args[args.indexOf('--session-id') + 1]
const transcriptPath = (id: string): string =>
  path.join(process.env.HOME!, '.claude', 'projects', encodePathToSlug(cwd), `${id}.jsonl`)

/** The CLI writes the transcript; a record is dropped only when it is gone. */
async function wrote(id: string): Promise<void> {
  await fs.mkdir(path.dirname(transcriptPath(id)), { recursive: true })
  await fs.writeFile(transcriptPath(id), '{}\n')
}

/** Quit Harnu and start it again: only what is on disk survives. */
async function restart(): Promise<void> {
  await records.sessionRecordsSettled()
  records.resetSessionRecordsForTest()
  await records.configureSessionRecords(storeDir)
}

const spawned = { agentControlled: true, spawnedBy: 'agent' } // `create_session`
const dispatched = { spawnedBy: 'agent' } // a card or manifest dispatch
const resume = (id: string): Record<string, unknown> => ({
  kind: 'claude-resume',
  claudeSessionId: id
})

describe('session records', () => {
  it('a resumed agent session stays an agent session', async () => {
    const first = await create(spawned)
    const sid = sidOf(first.args)
    expect(roleOf(first.args)).toBe('brief')
    expect(first.args).not.toContain(MCP_CONFIG)
    expect(first.args).not.toContain(BYPASS)
    await wrote(sid)
    await restart()

    // Resumed by the operator, who says nothing about who started it.
    for (const opts of [resume(sid), { ...resume(sid), kind: 'claude-fork' }]) {
      const again = await create(opts)
      expect(roleOf(again.args)).toBe('brief')
      expect(again.args).not.toContain(MCP_CONFIG)
      expect(again.args).not.toContain(BYPASS)
      expect(again.env.HARNU_BOOT_HOOK).toBe('1')
    }

    const card = sidOf((await create(dispatched)).args)
    await wrote(card)
    await restart()
    const resumedCard = await create(resume(card))
    expect(roleOf(resumedCard.args)).toBe('brief')
    expect(resumedCard.args).toContain(MCP_CONFIG)
    expect(resumedCard.args).toContain(BYPASS)

    const unrecorded = await create(resume(randomUUID()))
    expect(roleOf(unrecorded.args)).toBe('inject')
    expect(unrecorded.args).toContain(MCP_CONFIG)
    expect(unrecorded.args).toContain(BYPASS)
  })

  it('a fork is recorded with the origin it copies', async () => {
    const sid = sidOf((await create(spawned)).args)
    const copy = sidOf((await create({ kind: 'claude-fork', claudeSessionId: sid })).args)
    expect(copy).not.toBe(sid)
    await expect(records.sessionOrigin(copy)).resolves.toBe('spawned')
  })

  it('a session the operator starts is recorded as theirs, a read-only companion not at all', async () => {
    const mine = sidOf((await create({})).args)
    await expect(records.sessionRecord(mine)).resolves.toMatchObject({ origin: 'yours' })
    const companion = sidOf((await create({ readOnly: true })).args)
    await expect(records.sessionRecord(companion)).resolves.toBeUndefined()
  })

  it('your shell panes lack HARNU_BOOT_HOOK; other children have it', async () => {
    expect((await create({})).env.HARNU_BOOT_HOOK).toBe('1')
    expect((await create(spawned)).env.HARNU_BOOT_HOOK).toBe('1')
    expect((await create({ kind: 'shell' })).env.HARNU_BOOT_HOOK).toBeUndefined()
    const terminal = { terminalId: 'mine', folder: cwd, origin: 'operator' }
    expect((await create({ kind: 'shell', terminal })).env.HARNU_BOOT_HOOK).toBeUndefined()
    await pty.createTerminalPty({ terminalId: 'theirs', folder: cwd, ownerSessionId: null })
    expect(h.spawns.at(-1)!.env.HARNU_BOOT_HOOK).toBe('1')
  })

  it('a --settings file that keeps the hooks out leaves your session to the global hook', async () => {
    h.boot = ['--settings', '/tmp/harnu-test/operator-settings.json']
    expect((await create({})).env.HARNU_BOOT_HOOK).toBeUndefined()
    // An agent's session stays quiet: the global hook would hand it the operator's handoff.
    expect((await create(dispatched)).env.HARNU_BOOT_HOOK).toBe('1')
    h.boot = ['--settings', '{"model":"sonnet"}']
    expect((await create({})).env.HARNU_BOOT_HOOK).toBe('1')
  })

  it('drops a record only when its transcript is gone', async () => {
    const kept = sidOf((await create(spawned)).args)
    const gone = sidOf((await create(spawned)).args)
    await wrote(kept)
    await wrote(gone)
    await restart()
    await expect(records.listSessionRecords()).resolves.toHaveLength(2)
    await fs.rm(transcriptPath(gone))
    await restart()
    expect((await records.listSessionRecords()).map((r) => r.id)).toEqual([kept])
  })

  it('a corrupt record file never gives a session more rights', async () => {
    const sid = sidOf((await create(spawned)).args)
    await wrote(sid)
    await records.sessionRecordsSettled()
    const file = path.join(storeDir, 'session-records.json')
    await fs.writeFile(file, '{"version":1,"sess')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await restart()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session-records'))
    warn.mockRestore()

    // Nothing says who started it, so it gets an agent's rights.
    const again = await create(resume(sid))
    expect(again.args).not.toContain(MCP_CONFIG)
    expect(again.args).not.toContain(BYPASS)
    await expect(fs.readFile(`${file}.damaged`, 'utf8')).resolves.toBe('{"version":1,"sess')

    // What starts from here on is recorded as usual, and the loss is still known next time.
    const mine = sidOf((await create({})).args)
    await wrote(mine)
    await restart()
    await expect(records.sessionOrigin(mine)).resolves.toBe('yours')
    await expect(records.sessionOrigin(randomUUID())).resolves.toBe('spawned')
    // A resume of an unknown session is not written down as anybody's.
    const unknown = randomUUID()
    await create(resume(unknown))
    await expect(records.sessionRecord(unknown)).resolves.toBeUndefined()
  })

  it('a record file that cannot be read is left alone and gives no more rights', async () => {
    const file = path.join(storeDir, 'session-records.json')
    await fs.mkdir(file) // reading it fails with EISDIR
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await restart()
    await expect(records.sessionOrigin(randomUUID())).resolves.toBe('spawned')
    await create({})
    await records.sessionRecordsSettled()
    await expect(fs.stat(file).then((s) => s.isDirectory())).resolves.toBe(true)
    warn.mockRestore()
  })

  it('an entry whose origin is not one of the three reads as an agent session', async () => {
    const id = randomUUID()
    await wrote(id)
    await fs.writeFile(
      path.join(storeDir, 'session-records.json'),
      JSON.stringify({ version: 1, sessions: { [id]: { origin: 'root' } } })
    )
    await restart()
    await expect(records.sessionOrigin(id)).resolves.toBe('spawned')
    await expect(records.sessionOrigin(randomUUID())).resolves.toBe('yours')
  })

  // Last: a quit leaves the PTY host down, so nothing can be spawned after it.
  it('a close, a park and a quit are each seen as the end; a resume is a start again', async () => {
    const ended = async (id: string): Promise<boolean> =>
      (await records.sessionRecord(id))!.endedAt !== undefined

    const closed = await create({})
    await expect(ended(sidOf(closed.args))).resolves.toBe(false)
    h.handlers.get('pty:destroy')!({}, closed.id)
    await expect(ended(sidOf(closed.args))).resolves.toBe(true)

    await create(resume(sidOf(closed.args)))
    await expect(ended(sidOf(closed.args))).resolves.toBe(false)

    const parked = await create({ sessionKey: 'synthetic-parked' })
    await h.handlers.get('pty:park')!({}, 'synthetic-parked')
    await expect(ended(sidOf(parked.args))).resolves.toBe(true)

    const running = await create({ sessionKey: 'synthetic-running' })
    await expect(ended(sidOf(running.args))).resolves.toBe(false)
    await pty.quitPtys()
    await expect(ended(sidOf(running.args))).resolves.toBe(true)
  })
})
