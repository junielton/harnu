/**
 * T358 S3 — Review Focus #5: the `mission_*` verb family must not open a path
 * into the two spawn shapes that WITHHOLD Harnu's MCP server, and must not be
 * over-withheld from the one that keeps it.
 *
 * Withholding is argv-level (`pty.ts`, `pty:create`): an `agentControlled`
 * spawn (an agent's own `create_session`) and a `readOnly` spawn (a T245 review
 * companion) are built WITHOUT Harnu's app-managed `--mcp-config`, so they get no
 * Harnu MCP server — and so no `mission_*` verb — at all. A manifest/board
 * dispatch (`spawnedBy: 'agent'`, not `agentControlled`) keeps the config, and
 * the server behind it registers every entry of `WIRED_TOOLS`.
 *
 * No other test drives `pty:create`'s argv (the other `pty-*` suites pin pure
 * helpers), so this one does, end to end: electron's `ipcMain` and `node-pty`'s
 * `spawn` are mocked to capture the handler and the exact argv it spawns;
 * everything between them — the kind branches, the `--mcp-config` ordering,
 * the permission downgrades — is the real code.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  spawns: [] as Array<{ command: string; args: string[] }>,
  onSpawn: null as ((args: string[]) => void) | null,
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
    on: (): void => {}
  }
}))

vi.mock('node-pty', () => ({
  spawn: (command: string, args: string[]): unknown => {
    h.spawns.push({ command, args: [...args] })
    h.onSpawn?.(args)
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

// The environment probes around the argv build — stubbed so the test never
// depends on a real `claude` binary, the operator's boot config, or a login shell.
vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
}))
vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudeBootArgs: async (
    _cwd: string | undefined,
    base: string[]
  ): Promise<{ args: string[]; env: Record<string, string> }> => ({ args: [...base], env: {} }),
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({})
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

const MCP_CONFIG = '/tmp/harnu-test/mcp-config.json'
let cwd: string

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-pty-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-pty-cwd-'))
  const pty = await import('../src/main/pty')
  // The MCP server is ON: every non-withheld claude spawn gets this config.
  pty.setMcpArgsProvider(() => ['--mcp-config', MCP_CONFIG])
  pty.registerPtyHandlers(() => null)
})

/** Drive the real `pty:create` handler and return the argv it spawned. */
async function spawnArgv(opts: Record<string, unknown>): Promise<string[]> {
  const create = h.handlers.get('pty:create')
  if (!create) throw new Error('pty:create was not registered')
  const before = h.spawns.length
  await create({}, { cwd, cols: 80, rows: 24, kind: 'claude-new', ...opts })
  expect(h.spawns.length).toBe(before + 1)
  const spawned = h.spawns[h.spawns.length - 1]
  expect(spawned.command).toBe('/usr/bin/claude')
  return spawned.args
}

describe('pty:create — Harnu MCP withholding once mission_* exists (Review Focus #5)', () => {
  // These are the two shapes with no scoped provider: a later group wires one, and may run first.
  beforeAll(async () => {
    const pty = await import('../src/main/pty')
    pty.setScopedMcpArgsProvider(async () => [])
  })

  it('precondition: the catalog the server registers really carries the mission_* verbs', async () => {
    const { WIRED_TOOLS } = await import('../src/main/mcp/tool-handlers')
    const missionOps = WIRED_TOOLS.filter((t) => t.op.startsWith('mission_'))
    expect(missionOps.map((t) => t.op).sort()).toEqual([
      'mission_add_ac',
      'mission_add_milestone',
      'mission_add_step',
      'mission_attach',
      'mission_clear_blocker',
      'mission_create',
      'mission_get',
      'mission_link',
      'mission_list',
      'mission_log',
      'mission_request_close',
      'mission_set_blocker',
      'mission_set_done_when',
      'mission_settle_ac',
      'mission_update_step'
    ])
    for (const t of missionOps) expect(typeof t.handler, t.op).toBe('function')
  })

  it('an agentControlled spawn (create_session) gets NO Harnu MCP server', async () => {
    const argv = await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
    expect(argv).not.toContain('--mcp-config')
    expect(argv).not.toContain(MCP_CONFIG)
  })

  it('a readOnly spawn (review companion) gets NO Harnu MCP server', async () => {
    const argv = await spawnArgv({ readOnly: true })
    expect(argv).not.toContain('--mcp-config')
    expect(argv).not.toContain(MCP_CONFIG)
  })

  it("a manifest-dispatched spawn (spawnedBy: 'agent') keeps the server — and with it every mission_* verb", async () => {
    const argv = await spawnArgv({ spawnedBy: 'agent' })
    const at = argv.indexOf('--mcp-config')
    expect(at).toBeGreaterThanOrEqual(0)
    expect(argv[at + 1]).toBe(MCP_CONFIG)
  })

  it('an operator spawn keeps the server too (the withholding is scoped to the two shapes)', async () => {
    const argv = await spawnArgv({ spawnedBy: 'operator' })
    expect(argv).toContain('--mcp-config')
  })
})

// ---- Missions v4 S-25 (BUG-253): the credential of a session Harnu spawns for a step -------------

describe('pty:create — a session Harnu spawns for a step holds the scoped verbs of its role (S-25)', () => {
  const SCOPED_CONFIG = '/tmp/harnu-test/scoped-mcp/session.json'
  const STEP = { role: 'worker', missionId: 'mnt-aaaaaaaa', stepId: 'stp-1' } as const
  const seen: Array<Record<string, unknown>> = []

  const wireScoped = async (): Promise<void> => {
    const pty = await import('../src/main/pty')
    const { scopedAllowedTools } = await import('../src/main/mcp/scope')
    pty.setScopedMcpArgsProvider(async (scope) => {
      seen.push({ ...scope })
      // What the server does: write the bearer into a 0600 file and hand back its PATH, never the bearer.
      return ['--mcp-config', SCOPED_CONFIG, '--allowedTools', scopedAllowedTools(scope).join(',')]
    })
  }

  beforeAll(wireScoped)

  const pendingFor = async (spawn: Record<string, unknown>): Promise<void> => {
    const { registerPendingSpawn } = await import('../src/main/mcp/scope')
    registerPendingSpawn(cwd, spawn as never)
  }

  it('a create_session for a step gets the scoped config, a session id Harnu minted, and not the full server', async () => {
    seen.length = 0
    await pendingFor(STEP)
    const argv = await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })

    const at = argv.indexOf('--mcp-config')
    expect(at).toBeGreaterThanOrEqual(0)
    expect(argv[at + 1]).toBe(SCOPED_CONFIG)
    expect(argv).not.toContain(MCP_CONFIG)

    // The id is minted here and passed with --session-id, so the credential can carry it.
    const sid = argv[argv.indexOf('--session-id') + 1]
    expect(sid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ ...STEP, sessionId: sid, folder: cwd })

    // The role's verbs are auto-allowed, and only those.
    const allowed = argv[argv.indexOf('--allowedTools') + 1]
    expect(allowed).toContain('mcp__harnu__mission_log')
    expect(allowed).not.toContain('mcp__harnu__mission_attach')
    // The model is told what it is bound to; the credential itself is nowhere on the command line.
    expect(argv.join('\n')).toContain('mnt-aaaaaaaa')
    expect(argv.join('\n')).not.toContain('scp_')
  })

  // Memory chapter 6, S-2: a `create_session` child with no step is a `reader` (two memory reads).
  it('the credential is for one spawn: the next agent-controlled spawn in the folder is a reader', async () => {
    await pendingFor(STEP)
    await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
    seen.length = 0
    await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
    expect(seen.map((s) => s.role)).toEqual(['reader'])
    expect(seen[0]).not.toHaveProperty('stepId')
  })

  it('an agent-controlled spawn with no step holds the two memory reads and no step verb', async () => {
    const argv = await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
    expect(argv[argv.indexOf('--allowedTools') + 1]).toBe(
      'mcp__harnu__memory_read,mcp__harnu__memory_query'
    )
    expect(argv).not.toContain(MCP_CONFIG)
  })

  it('a step session is granted the memory reads', async () => {
    seen.length = 0
    await pendingFor(STEP)
    await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
    expect(seen[0]).toMatchObject({ role: 'worker', memory: true })
  })

  it('a read-only companion never takes a credential, even when one is waiting in its folder', async () => {
    const { dropPendingSpawn, takePendingSpawn } = await import('../src/main/mcp/scope')
    await pendingFor(STEP)
    const argv = await spawnArgv({ readOnly: true })
    expect(argv).not.toContain('--mcp-config')
    // ...and it did not use the credential up: the spawn it was noted for can still take it.
    expect(takePendingSpawn(cwd)).toBeDefined()
    dropPendingSpawn(cwd)
  })

  it('a server that is off hands back no config: the session spawns without one', async () => {
    const pty = await import('../src/main/pty')
    pty.setScopedMcpArgsProvider(async () => [])
    await pendingFor(STEP)
    const argv = await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
    expect(argv).not.toContain('--mcp-config')
    await wireScoped()
  })
})

// ---- Missions v4 S-26 (AC-68): the credential of a session a card's dispatch spawns for a step ----

describe('pty:create — a card the drain or the board dispatches for a step holds the verbs of its step (S-26)', () => {
  const SCOPED_CONFIG = '/tmp/harnu-test/scoped-mcp/card-session.json'
  const STEP = { role: 'worker', missionId: 'mnt-bbbbbbbb', stepId: 'stp-2' } as const
  const seen: Array<Record<string, unknown>> = []

  beforeAll(async () => {
    const pty = await import('../src/main/pty')
    const { scopedAllowedTools } = await import('../src/main/mcp/scope')
    pty.setScopedMcpArgsProvider(async (scope) => {
      seen.push({ ...scope })
      return ['--mcp-config', SCOPED_CONFIG, '--allowedTools', scopedAllowedTools(scope).join(',')]
    })
  })

  const pendingFor = async (): Promise<void> => {
    const { registerPendingSpawn } = await import('../src/main/mcp/scope')
    registerPendingSpawn(cwd, STEP)
  }

  it('a manifest-dispatched spawn for a step gets the scoped config, a minted session id, and not the full server', async () => {
    seen.length = 0
    await pendingFor()
    const argv = await spawnArgv({ spawnedBy: 'agent' })

    const at = argv.indexOf('--mcp-config')
    expect(at).toBeGreaterThanOrEqual(0)
    expect(argv[at + 1]).toBe(SCOPED_CONFIG)
    expect(argv).not.toContain(MCP_CONFIG)
    const sid = argv[argv.indexOf('--session-id') + 1]
    expect(sid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ ...STEP, sessionId: sid, folder: cwd })
    const allowed = argv[argv.indexOf('--allowedTools') + 1]
    expect(allowed).toContain('mcp__harnu__mission_log')
    expect(allowed).not.toContain('mcp__harnu__mission_attach')
  })

  it('it is the operator’s own dispatch, so its permissions are not downgraded as an agent-controlled spawn’s are', async () => {
    await pendingFor()
    const scoped = await spawnArgv({ spawnedBy: 'agent' })
    await pendingFor()
    const withheld = await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
    // Same note, two spawn shapes: only the agent-controlled one is rebuilt from the downgraded config.
    expect(scoped).toContain('--mcp-config')
    expect(withheld).toContain('--mcp-config')
    expect(scoped.join(' ')).not.toBe(withheld.join(' '))
  })

  it('a card spawn with no step keeps the full server, as before', async () => {
    const argv = await spawnArgv({ spawnedBy: 'agent' })
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(MCP_CONFIG)
  })

  it('an operator’s own new session never takes the credential waiting for a card’s spawn', async () => {
    const { takePendingSpawn, dropPendingSpawn } = await import('../src/main/mcp/scope')
    await pendingFor()
    const argv = await spawnArgv({ spawnedBy: 'operator' })
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(MCP_CONFIG)
    expect(takePendingSpawn(cwd)).toBeDefined()
    dropPendingSpawn(cwd)
  })
})

// ---- BUG-6: a step's session that is resumed keeps the credential of its step ------------------------

describe('pty:create — a step session that is resumed keeps its scoped verbs (BUG-6)', () => {
  const SCOPED_CONFIG = '/tmp/harnu-test/scoped-mcp/resumed.json'
  const STEP = { role: 'worker', missionId: 'mnt-cccccccc', stepId: 'stp-7' } as const
  const seen: Array<Record<string, unknown>> = []

  beforeAll(async () => {
    const pty = await import('../src/main/pty')
    const { scopedAllowedTools } = await import('../src/main/mcp/scope')
    pty.setScopedMcpArgsProvider(async (scope) => {
      seen.push({ ...scope })
      return ['--mcp-config', SCOPED_CONFIG, '--allowedTools', scopedAllowedTools(scope).join(',')]
    })
  })

  /** Start a worker for STEP the way create_session does, and return the session id Harnu minted. */
  const startWorker = async (opts: Record<string, unknown>): Promise<string> => {
    const { registerPendingSpawn } = await import('../src/main/mcp/scope')
    registerPendingSpawn(cwd, STEP)
    const argv = await spawnArgv(opts)
    return argv[argv.indexOf('--session-id') + 1]
  }

  it('a worker resumed after a pause, as the operator resumes it, gets its scoped config and not the full server', async () => {
    const sid = await startWorker({ agentControlled: true, spawnedBy: 'agent' })
    seen.length = 0
    // The usage-limit reset (or the operator selecting the parked row) brings it back as a plain resume.
    const argv = await spawnArgv({ kind: 'claude-resume', claudeSessionId: sid })

    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(SCOPED_CONFIG)
    expect(argv).not.toContain(MCP_CONFIG)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ ...STEP, sessionId: sid, folder: cwd })
    expect(argv[argv.indexOf('--allowedTools') + 1]).toContain('mcp__harnu__mission_settle_ac')
  })

  it('a worker resumed as an agent-controlled spawn also gets its scoped config back', async () => {
    const sid = await startWorker({ spawnedBy: 'agent' })
    const argv = await spawnArgv({
      kind: 'claude-resume',
      claudeSessionId: sid,
      agentControlled: true,
      spawnedBy: 'agent'
    })
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(SCOPED_CONFIG)
    // It is told again what it is bound to, so it knows not to pass a sessionId. (This suite's boot
    // mock drops the preamble on the operator's branch; the agent branch builds the real argv.)
    expect(argv.join('\n')).toContain('mnt-cccccccc')
  })

  it('a resume of a session never started for a step is unchanged: the full server', async () => {
    const argv = await spawnArgv({
      kind: 'claude-resume',
      claudeSessionId: '0e4c2a9e-1111-4222-8333-444455556666'
    })
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(MCP_CONFIG)
  })

  it('a fork of a worker is a new session: it does not inherit the credential', async () => {
    const sid = await startWorker({ agentControlled: true, spawnedBy: 'agent' })
    const argv = await spawnArgv({ kind: 'claude-fork', claudeSessionId: sid })
    // It does inherit that an agent started it (BUG-390): no server at all.
    expect(argv).not.toContain('--mcp-config')
  })

  it('a read-only companion resuming a worker transcript never takes its credential', async () => {
    const sid = await startWorker({ agentControlled: true, spawnedBy: 'agent' })
    const argv = await spawnArgv({ kind: 'claude-resume', claudeSessionId: sid, readOnly: true })
    expect(argv).not.toContain('--mcp-config')
  })
})

// ---- Automations P5 S-12 (R-7, AC-4): sessions a Make changes run starts ------------------------------

describe('pty:create — a session a run starts gets no harnu.mcp.json and is in the run set before it spawns (S-12)', () => {
  const RUN = '55555555-5555-4555-8555-555555555555'
  const SCOPED_CONFIG = '/tmp/harnu-test/scoped-mcp/run-card.json'
  const STEP = { role: 'worker', missionId: 'mnt-dddddddd', stepId: 'stp-3' } as const
  /** Whether the session id on the argv was in the run set when node-pty spawned it. */
  let notedAtSpawn: boolean | null = null

  beforeAll(async () => {
    const pty = await import('../src/main/pty')
    const { scopedAllowedTools } = await import('../src/main/mcp/scope')
    pty.setScopedMcpArgsProvider(async (scope) => [
      '--mcp-config',
      SCOPED_CONFIG,
      '--allowedTools',
      scopedAllowedTools(scope).join(',')
    ])
    const { isTickSession } = await import('../src/main/automations/tick-sessions')
    h.onSpawn = (args) => {
      const at = args.indexOf('--session-id')
      notedAtSpawn = at >= 0 ? isTickSession(args[at + 1]) : null
    }
  })

  const ticks = async (): Promise<typeof import('../src/main/automations/tick-sessions')> =>
    import('../src/main/automations/tick-sessions')

  it("a run's create_session child: no config, and its id noted before the spawn", async () => {
    const t = await ticks()
    t.noteRunSpawn({ run: RUN, folder: cwd, agentOnly: true })
    notedAtSpawn = null
    const argv = await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
    expect(argv).not.toContain('--mcp-config')
    const sid = argv[argv.indexOf('--session-id') + 1]
    expect(notedAtSpawn).toBe(true)
    expect(t.isWithheldSession(sid)).toBe(true)
  })

  it("a card a run's manifest stamped: the drain's spawn withholds harnu.mcp.json and notes its id first", async () => {
    const t = await ticks()
    const prompt = 'Work on card run-card-a'
    t.noteRunSpawn({ run: RUN, prompt })
    notedAtSpawn = null
    const argv = await spawnArgv({ spawnedBy: 'agent', bootOverride: { prePrompt: prompt } })
    expect(argv).not.toContain(MCP_CONFIG)
    expect(argv).not.toContain('--mcp-config')
    const sid = argv[argv.indexOf('--session-id') + 1]
    expect(notedAtSpawn).toBe(true)
    expect(t.isWithheldSession(sid)).toBe(true)
    // AC-4: the drained card's session that stops, fails or needs input fires no session trigger.
    const { sessionEvent } = await import('../src/main/automations/events-core')
    for (const e of [
      { next: 'idle', event: 'Stop' },
      { next: 'failed', event: 'StopFailure' },
      { next: 'needs-input', event: 'Notification' }
    ]) {
      const base = { folder: cwd, prev: 'working', ts: 1, ...e }
      expect(sessionEvent({ sessionId: sid, ...base } as never, t.tickSessions())).toBeNull()
      expect(
        sessionEvent({ sessionId: 'op-sid', ...base } as never, t.tickSessions())
      ).not.toBeNull()
    }
  })

  it("a step card a run's manifest stamped keeps its step credential, and never the full server", async () => {
    const t = await ticks()
    const { registerCardSpawn } = await import('../src/main/mcp/scope')
    const prompt = 'Work on card run-step-card'
    registerCardSpawn({ spawn: STEP, folder: cwd, prompt })
    t.noteRunSpawn({ run: RUN, prompt })
    const argv = await spawnArgv({ spawnedBy: 'agent', bootOverride: { prePrompt: prompt } })
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(SCOPED_CONFIG)
    expect(argv).not.toContain(MCP_CONFIG)
    expect(t.isWithheldSession(argv[argv.indexOf('--session-id') + 1])).toBe(true)
  })

  it('a card the run did not stamp drains with the shared config, as before', async () => {
    const t = await ticks()
    t.noteRunSpawn({ run: RUN, prompt: 'Work on card stamped-by-a-run' })
    const argv = await spawnArgv({
      spawnedBy: 'agent',
      bootOverride: { prePrompt: 'Work on card stamped-by-the-operator' }
    })
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(MCP_CONFIG)
    expect(t.isWithheldSession(argv[argv.indexOf('--session-id') + 1])).toBe(false)
  })

  it('a resume of a session a run started withholds harnu.mcp.json too', async () => {
    const t = await ticks()
    t.noteRunSpawn({ run: RUN, folder: cwd, agentOnly: true })
    const first = await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
    const sid = first[first.indexOf('--session-id') + 1]
    // Parked, paused or after a restart, it comes back as a plain resume from the renderer.
    const argv = await spawnArgv({ kind: 'claude-resume', claudeSessionId: sid })
    expect(argv).not.toContain('--mcp-config')
    expect(t.isTickSession(sid)).toBe(true)
  })

  it('a resumed step card a run stamped keeps its step credential', async () => {
    const t = await ticks()
    const { registerCardSpawn } = await import('../src/main/mcp/scope')
    const prompt = 'Work on card run-step-resume'
    registerCardSpawn({ spawn: STEP, folder: cwd, prompt })
    t.noteRunSpawn({ run: RUN, prompt })
    const first = await spawnArgv({ spawnedBy: 'agent', bootOverride: { prePrompt: prompt } })
    const sid = first[first.indexOf('--session-id') + 1]
    const argv = await spawnArgv({ kind: 'claude-resume', claudeSessionId: sid })
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(SCOPED_CONFIG)
    expect(argv).not.toContain(MCP_CONFIG)
  })

  it("an operator's own new session never takes a run's note", async () => {
    const t = await ticks()
    t.noteRunSpawn({ run: RUN, folder: cwd, agentOnly: true })
    const argv = await spawnArgv({ spawnedBy: 'operator' })
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(MCP_CONFIG)
    expect(t.takeRunSpawn(cwd, Date.now(), { agentControlled: true })).toBe(RUN)
  })
})

describe("pty:create — a worker's session and what it starts hold in memory what a run's do (P6)", () => {
  const SCOPED_CONFIG = '/tmp/harnu-test/scoped-mcp/job.json'
  const roles: string[] = []
  const hooks: Array<{ role?: string; runTools?: boolean }> = []

  beforeAll(async () => {
    const pty = await import('../src/main/pty')
    pty.setScopedMcpArgsProvider(async (scope) => {
      roles.push(scope.role)
      return ['--mcp-config', SCOPED_CONFIG]
    })
    pty.setHookSettingsProvider((opts) => {
      hooks.push({ ...opts })
      return null
    })
    h.onSpawn = null
  })

  const sessionOf = (argv: string[]): string => argv[argv.indexOf('--session-id') + 1]

  const startWorker = async (prompt: string): Promise<string[]> => {
    const { noteWorkerSpawn } = await import('../src/main/automations/tick-sessions')
    noteWorkerSpawn(prompt, Date.now(), { workerId: 'wk-1', folder: cwd })
    return spawnArgv({ spawnedBy: 'agent', bootOverride: { prePrompt: prompt } })
  }

  it("the worker's own session: its job's credential, no start text, never yours", async () => {
    const records = await import('../src/main/session-records')
    roles.length = 0
    hooks.length = 0
    const argv = await startWorker('Worker prompt one')
    expect(roles).toEqual(['job'])
    expect(argv).not.toContain(MCP_CONFIG)
    expect(hooks.at(-1)).toMatchObject({ role: 'agent', runTools: true })
    await records.sessionRecordsSettled()
    expect(await records.sessionRecord(sessionOf(argv))).toMatchObject({
      origin: 'dispatched',
      capped: true
    })
  })

  it('a worker session brought back with no record left is not written as yours', async () => {
    const records = await import('../src/main/session-records')
    const { noteWorkerSession } = await import('../src/main/automations/tick-sessions')
    const sid = '66666666-6666-4666-8666-666666666666'
    await noteWorkerSession(sid, { workerId: 'wk-2', folder: cwd })
    roles.length = 0
    await spawnArgv({ kind: 'claude-resume', claudeSessionId: sid })
    await records.sessionRecordsSettled()
    expect(roles).toEqual(['job'])
    expect((await records.sessionRecord(sid))?.origin).not.toBe('yours')
  })

  it("its create_session child gets no verb, no memory and no start text, as a run's does", async () => {
    const t = await import('../src/main/automations/tick-sessions')
    for (const run of ['worker:wk-1', '55555555-5555-4555-8555-555555555555']) {
      t.noteRunSpawn({ run, folder: cwd, agentOnly: true })
      roles.length = 0
      hooks.length = 0
      const argv = await spawnArgv({ agentControlled: true, spawnedBy: 'agent' })
      expect(argv, run).not.toContain('--mcp-config')
      expect(roles, run).toEqual([])
      expect(hooks.at(-1), run).toMatchObject({ role: 'agent', runTools: true })
    }
  })

  it("with no record, a job's session resumed by the operator stays capped, as does a run's child", async () => {
    const records = await import('../src/main/session-records')
    const t = await import('../src/main/automations/tick-sessions')
    const job = '77777777-7777-4777-8777-777777777777'
    const run = '88888888-8888-4888-8888-888888888888'
    await t.noteWorkerSession(job, { workerId: 'wk-3', folder: cwd })
    await t.noteRunSpawnedSession(run)
    const resume = async (sid: string): Promise<string[]> => {
      const argv = await spawnArgv({ kind: 'claude-resume', claudeSessionId: sid })
      await records.sessionRecordsSettled()
      return argv
    }
    for (const sid of [job, run]) {
      await resume(sid)
      expect(await records.sessionRecord(sid), sid).toMatchObject({
        origin: 'dispatched',
        capped: true
      })
    }
    // The store that names workers and runs is gone: the record alone holds them now. Neither is
    // the operator's, so neither gets the start text.
    t.resetTickSessionsForTests()
    const pty = await import('../src/main/pty')
    const roles: Array<string | undefined> = []
    pty.setHookSettingsProvider((o) => (roles.push(o.role), null))
    for (const sid of [run, job]) {
      expect(await resume(sid), sid).not.toContain(MCP_CONFIG)
      expect(roles.at(-1), sid).not.toBe('inject')
    }
  })
})
