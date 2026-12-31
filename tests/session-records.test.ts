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
import { noticeI18nOf } from '../src/renderer/src/stores/command-router'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  spawns: [] as Array<{ args: string[]; env: Record<string, string> }>,
  /** What the operator's boot config adds to the argv. */
  boot: [] as string[],
  userDataDir: '',
  /** A file whose whole write fails, by the end of its name. */
  unwritable: undefined as string | undefined,
  written: [] as string[]
}))

vi.mock('../src/main/mcp/atomic-write', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/mcp/atomic-write')>()
  return {
    atomicWriteFile: async (...args: Parameters<typeof real.atomicWriteFile>): Promise<void> => {
      if (h.unwritable && String(args[0]).endsWith(h.unwritable)) throw new Error('ENOSPC')
      await real.atomicWriteFile(...args)
      h.written.push(String(args[0]))
    }
  }
})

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
  h.unwritable = undefined
  storeDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-rec-store-'))
  records.resetSessionRecordsForTest()
  await records.configureSessionRecords(storeDir)
})

afterEach(async () => {
  await records.sessionRecordsSettled()
  vi.restoreAllMocks()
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

// In file order: the last test quits, which leaves the PTY host down for whatever runs after it.
describe('session records', { shuffle: false }, () => {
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
    await fs.rm(`${file}.prev`) // no copy to fall back on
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

  // ── Delta 1: the record file survives damage, and a loss is said out loud ──────────────────

  const recordFile = (): string => path.join(storeDir, 'session-records.json')
  const onDisk = async (): Promise<{ told?: string; sessions: Record<string, unknown> }> =>
    JSON.parse(await fs.readFile(recordFile(), 'utf8'))

  /** An agent's session with a transcript, noted as started. */
  async function agentSession(): Promise<string> {
    const id = randomUUID()
    await wrote(id)
    await records.noteSessionStarted(id, 'spawned')
    await records.sessionRecordsSettled()
    return id
  }

  /** A folder where the record file is: it can neither be read nor written over. */
  async function block(): Promise<() => Promise<void>> {
    const kept = `${recordFile()}.kept`
    await fs.rename(recordFile(), kept).catch(() => {})
    await fs.mkdir(recordFile())
    return async () => {
      await fs.rmdir(recordFile())
      await fs.rename(kept, recordFile()).catch(() => {})
    }
  }

  /** What the operator is told from here on. */
  function listen(delivers = true): string[] {
    const told: string[] = []
    records.setSessionRecordsNotifier(async (problem) => {
      told.push(problem)
      return delivers
    })
    return told
  }

  const quiet = (): void => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  }

  it.each(['{"version":1,"sess', ''])(
    'a damaged record file (%j) is read from the good file before it',
    async (damage) => {
      quiet()
      const first = await agentSession()
      await agentSession()
      await fs.writeFile(recordFile(), damage)
      await restart()
      const told = listen()
      await expect(records.sessionOrigin(first)).resolves.toBe('spawned')
      await expect(records.sessionOrigin(randomUUID())).resolves.toBe('yours')
      await records.sessionRecordsSettled()
      expect((await onDisk()).sessions[first]).toBeDefined()
      await expect(fs.readFile(`${recordFile()}.damaged`, 'utf8')).resolves.toBe(damage)
      expect(told).toEqual([])
    }
  )

  it('an unreadable record file is read from the good file before it, and a new agent session is not lost', async () => {
    quiet()
    const first = await agentSession()
    await agentSession()
    const unblock = await block()
    await restart()
    await expect(records.sessionOrigin(first)).resolves.toBe('spawned')
    await expect(records.sessionOrigin(randomUUID())).resolves.toBe('yours')

    const later = await agentSession() // cannot be written
    await restart()
    await expect(records.sessionOrigin(later)).resolves.toBe('spawned')
    await unblock()
  })

  it('with neither file readable the history is lost, also across a restart, and is recorded once a write works', async () => {
    quiet()
    const old = await agentSession()
    await fs.rm(`${recordFile()}.prev`) // no copy to fall back on
    let unblock = await block()
    await restart()
    const told = listen()
    expect(told).toEqual(['lost'])
    await expect(records.sessionOrigin(randomUUID())).resolves.toBe('spawned')
    const during = await agentSession()

    // Readable again only after Harnu has quit: nothing of that run reached the file.
    await unblock()
    await restart()
    await expect(records.sessionOrigin(during)).resolves.toBe('spawned')
    await expect(records.sessionOrigin(old)).resolves.toBe('spawned')

    // Readable again while Harnu runs: what started meanwhile is written, beside what was there.
    await fs.rm(`${recordFile()}.prev`, { force: true })
    unblock = await block()
    await restart()
    const meanwhile = await agentSession()
    await unblock()
    await agentSession()
    const saved = (await onDisk()).sessions
    expect(Object.keys(saved)).toEqual(expect.arrayContaining([old, meanwhile]))
  })

  it('a resume writes a dispatched session down only when it holds less, and never after a loss', async () => {
    const [full, less] = [randomUUID(), randomUUID()]
    await records.noteSessionResumed(full, 'dispatched')
    await records.noteSessionResumed(less, 'dispatched', true)
    await expect(records.sessionRecord(full)).resolves.toBeUndefined()
    await expect(records.sessionRecord(less)).resolves.toMatchObject({
      origin: 'dispatched',
      capped: true
    })

    // After a loss a session with no record reads as `spawned`: `dispatched` would give it more.
    quiet()
    await records.sessionRecordsSettled()
    await fs.writeFile(`${recordFile()}.prev`, '{')
    await fs.writeFile(recordFile(), '{')
    await restart()
    const after = randomUUID()
    await expect(records.sessionOrigin(after)).resolves.toBe('spawned')
    await records.noteSessionResumed(after, 'dispatched', true)
    await expect(records.sessionOrigin(after)).resolves.toBe('spawned')
  })

  it('a loss found with no record file left is written down, so it is one loss', async () => {
    quiet()
    await fs.writeFile(`${recordFile()}.prev`, '{')
    await restart()
    await records.sessionRecordsSettled()
    const { historyLost } = (await onDisk()) as { historyLost?: string }
    expect(historyLost).toBeDefined()
    await restart()
    await records.sessionRecordsSettled()
    expect(((await onDisk()) as { historyLost?: string }).historyLost).toBe(historyLost)
  })

  const copies = (): Promise<string[]> =>
    Promise.all([recordFile(), `${recordFile()}.prev`].map((f) => fs.readFile(f, 'utf8')))

  it('a record file damaged right after an agent session was recorded loses nothing', async () => {
    quiet()
    const id = await agentSession()
    const [main, copy] = await copies()
    expect(copy).toBe(main)
    await fs.writeFile(recordFile(), '{')
    await restart()
    const told = listen()
    await expect(records.sessionOrigin(id)).resolves.toBe('spawned')
    await expect(records.sessionOrigin(randomUUID())).resolves.toBe('yours')
    await records.sessionRecordsSettled()
    expect(told).toEqual([])
  })

  it('after a stop between the two writes the record file wins, and the next write evens them', async () => {
    await agentSession()
    const before = (await copies())[1]
    const last = await agentSession()
    await fs.writeFile(`${recordFile()}.prev`, before) // Harnu stopped here
    await restart()
    await expect(records.sessionOrigin(last)).resolves.toBe('spawned')
    await agentSession()
    const [main, copy] = await copies()
    expect(copy).toBe(main)
  })

  it('writes the record file first and its copy second', async () => {
    h.written.length = 0
    await agentSession()
    expect(h.written).toEqual([recordFile(), `${recordFile()}.prev`])
  })

  it.each(['old', 'missing'])(
    'a start writes the copy again when it is %s, before any other change',
    async (state) => {
      quiet()
      await agentSession()
      const before = (await copies())[1]
      const last = await agentSession()
      const copy = `${recordFile()}.prev`
      if (state === 'old') await fs.writeFile(copy, before)
      else await fs.rm(copy)
      await restart()
      await records.sessionRecordsSettled()
      const [main, again] = await copies()
      expect(again).toBe(main)
      await fs.writeFile(recordFile(), '{')
      await restart()
      await expect(records.sessionOrigin(last)).resolves.toBe('spawned')
    }
  )

  it('a start with two copies that agree writes nothing', async () => {
    await agentSession()
    h.written.length = 0
    await restart()
    await records.sessionRecordsSettled()
    expect(h.written).toEqual([])
  })

  it('the cannot-save notice names the agent sessions at risk', async () => {
    let sent: Record<string, unknown> = {}
    await records.sessionRecordsNotice(async (_command, payload) => {
      sent = payload as Record<string, unknown>
    }, storeDir)('unwritten')
    expect(sent.description).toBe(en.scheduler.notice.recordsUnwritten)
    expect(sent.description).toMatch(/^Agent sessions opened since saving failed .*your rights/)
  })

  it('a copy that cannot be written never stops the record file, and is tried again', async () => {
    quiet()
    await agentSession()
    const told = listen()
    h.unwritable = '.prev'
    const id = await agentSession()
    expect((await onDisk()).sessions[id]).toBeDefined()
    // The older copy would leave this session out without a word, so it does not stay.
    await expect(fs.access(`${recordFile()}.prev`)).rejects.toThrow()
    await expect(fs.access(`${recordFile()}.lost`)).rejects.toThrow()
    h.unwritable = undefined
    await agentSession()
    const [main, copy] = await copies()
    expect(copy).toBe(main)
    expect(told).toEqual([])
  })

  it('a write that keeps failing is tried again and told once', async () => {
    quiet()
    await agentSession()
    const told = listen()
    const unblock = await block()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const unsaved = await agentSession()
      expect(told).toEqual([])
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(records.RECORDS_RETRY_MS)
        await records.sessionRecordsSettled()
      }
      expect(told).toEqual(['unwritten'])
      await unblock()
      await vi.advanceTimersByTimeAsync(records.RECORDS_RETRY_MS)
      await records.sessionRecordsSettled()
      expect((await onDisk()).sessions[unsaved]).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
    // It was saved in the end: nothing is lost.
    await restart()
    await expect(records.sessionOrigin(randomUUID())).resolves.toBe('yours')
  })

  it('a failed write that loses no agent session takes no rights away later', async () => {
    quiet()
    await agentSession()
    const unblock = await block()
    await records.noteSessionStarted(randomUUID(), 'yours')
    await records.sessionRecordsSettled()
    await unblock()
    await restart()
    await expect(records.sessionOrigin(randomUUID())).resolves.toBe('yours')
  })

  it('a loss is told once, and again while the notice was not delivered', async () => {
    quiet()
    await fs.writeFile(recordFile(), '{')
    await restart()
    expect(listen(false)).toEqual(['lost'])
    await restart()
    expect(listen()).toEqual(['lost'])
    await vi.waitFor(async () => expect((await onDisk()).told).toBeDefined())
    await restart()
    expect(listen()).toEqual([])
  })

  it('the notice is an Activity one, with keys both languages have', async () => {
    const sent: Array<[string, Record<string, unknown>]> = []
    let refusals = 2
    const tell = records.sessionRecordsNotice(
      async (command, payload) => {
        if (refusals-- > 0) throw new Error('renderer not ready')
        sent.push([command, payload as Record<string, unknown>])
      },
      storeDir,
      async () => {}
    )
    for (const problem of ['lost', 'unwritten'] as const)
      await expect(tell(problem)).resolves.toBe(true)
    expect(sent).toHaveLength(2)
    for (const [command, payload] of sent) {
      expect(command).toBe('notify.push')
      expect(payload).toMatchObject({ folderPath: storeDir, kind: 'warning' })
      const keys = noticeI18nOf(payload)!
      for (const key of [keys.titleKey!, keys.descriptionKey!]) {
        const leaf = key.replace('scheduler.notice.', '')
        expect(en.scheduler.notice).toHaveProperty(leaf)
        expect(ptBR.scheduler.notice).toHaveProperty(leaf)
      }
    }
  })

  it('a session chosen again is no longer closed with the pane it came from', async () => {
    const [pane, moved] = [randomUUID(), randomUUID()]
    const of = async (): Promise<string | undefined> => (await records.sessionRecord(moved))!.of
    await records.noteSessionContinued(moved, pane, 'yours')
    await records.noteRecordedStart(moved, false) // a compaction is not a new start
    await expect(of()).resolves.toBe(pane)

    for (const again of [
      () => records.noteSessionResumed(moved, 'yours'),
      () => records.noteSessionStarted(moved, 'yours'),
      () => records.noteRecordedStart(moved, true)
    ]) {
      await records.resetSessionRecordsForTest()
      await records.configureSessionRecords(storeDir)
      await records.noteSessionContinued(moved, pane, 'yours')
      await again()
      await expect(of()).resolves.toBeUndefined()
      await records.noteSessionEnded(pane)
      expect((await records.sessionRecord(moved))!.endedAt).toBeUndefined()
      await records.sessionRecordsSettled()
      await fs.rm(recordFile(), { force: true })
      await fs.rm(`${recordFile()}.prev`, { force: true })
    }
  })

  it('a transcript listing that fails prunes nothing', async () => {
    const id = await agentSession()
    const projects = path.join(process.env.HOME!, '.claude', 'projects')
    await fs.rename(projects, `${projects}.aside`)
    await fs.writeFile(projects, 'not a folder')
    try {
      await restart()
      await records.sessionRecordsSettled()
      await expect(records.sessionRecord(id)).resolves.toMatchObject({ origin: 'spawned' })
    } finally {
      await fs.rm(projects)
      await fs.rename(`${projects}.aside`, projects)
    }
  })

  it('a read-only copy of an agent session is an agent session', async () => {
    const sid = sidOf((await create(spawned)).args)
    const copy = await create({ kind: 'claude-fork', claudeSessionId: sid, readOnly: true })
    await expect(records.sessionOrigin(sidOf(copy.args))).resolves.toBe('spawned')
  })

  it('a session judged while the store still loads waits for it', async () => {
    const id = await agentSession()
    records.resetSessionRecordsForTest()
    const loaded = records.configureSessionRecords(storeDir)
    await expect(records.sessionOrigin(id)).resolves.toBe('spawned')
    await loaded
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
    // Quitting waits for the disk: the file says it already.
    const file = path.join(storeDir, 'session-records.json')
    const disk = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(disk.sessions[sidOf(running.args)].endedAt).toBeDefined()
    await expect(ended(sidOf(running.args))).resolves.toBe(true)
  })
})
