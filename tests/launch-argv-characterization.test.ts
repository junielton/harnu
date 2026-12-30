/**
 * T545 C2 characterization: the exact command line `createPty` hands to `node-pty` for every
 * `SpawnKind` path (launch, resume and fork, plus the shell and the missing-directory notice),
 * pinned byte for byte. Written BEFORE the session-identity part of the argv moved into the Claude
 * adapter (`src/main/providers/claude/adapter.ts`), and kept green after, so the move is proven not
 * to change one command line. A change that alters an argv on purpose updates the expectation here
 * in the same change (ADR-0028 §8, "A wider T542 corpus").
 *
 * `tests/pty-spawn-argv-golden.test.ts` (T475) pins the bare base argv with the boot config stubbed
 * away. This test runs the REAL boot-config resolution (`claude-boot.json` in a throwaway userData)
 * and wires every argv injector, so it also pins the order in which Harnu composes them: the app's
 * `--mcp-config`, the base, the boot config, the hook `--settings`, the `--plugin-dir`, and the
 * `-- <pre-prompt>` tail, for operator, agent-controlled, read-only and scoped spawns.
 *
 * Only probes of the machine are stubbed (the `claude` path, the login PATH, per-folder toggles,
 * the orchestrator arm state and the mode contract).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  userDataDir: '',
  spawns: [] as Array<{ command: string; args: string[]; opts: Record<string, unknown> }>,
  folderDefaultOn: false,
  armed: new Set<string>()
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
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

vi.mock('node-pty', () => ({
  spawn: (command: string, args: string[], opts: Record<string, unknown>): unknown => {
    h.spawns.push({ command, args: [...args], opts })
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
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUserProjectAutoOrganize: async (): Promise<boolean> => false,
  getUserProjectOrchestratorDefault: async (): Promise<boolean> => h.folderDefaultOn
}))
vi.mock('../src/main/orchestrator-guard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isArmed: async (id: string): Promise<boolean> => h.armed.has(id),
  arm: async (id: string): Promise<void> => {
    h.armed.add(id)
  }
}))
vi.mock('../src/main/extensions/extensions-loader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModeContract: async (): Promise<string> => ''
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))

import type { createPty as CreatePty } from '../src/main/pty'
import { ACCUMULATE_SEP } from '../src/main/claude-args'
import { autoOrganizeLine } from '../src/main/auto-organize-line'
import { HARNU_ORCHESTRATOR_DOC } from '../src/main/harnu-orchestrator'
import {
  READER_SPAWN_LINE,
  registerPendingSpawn,
  scopedSpawnLine,
  type PendingSpawn
} from '../src/main/mcp/scope'
import { resetSessionRecordsForTest } from '../src/main/session-records'

const RESUME_ID = '0b9d2f64-6c1e-4a52-9d0e-3f6a8c1b7e21'
const MINTED_ID = '7c1a9e35-2b44-4d8f-a6e0-5d3b9f2c4a18'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const APP_MCP = ['--mcp-config', '/app/harnu-mcp.json']
const SCOPED_MCP = [
  '--mcp-config',
  '/app/scoped-credential.json',
  '--allowedTools',
  'mcp__harnu__x'
]
const HOOK_BLOB = '{"hooks":{"SessionStart":[]}}'
const PLUGIN = ['--plugin-dir', '/staged/bundled-skills']

/** The boot config every "configured" case resolves: one of each kind of flag. */
const BOOT_GLOBAL = {
  model: 'sonnet',
  effort: 'high',
  permissionMode: 'bypassPermissions',
  appendSystemPrompt: 'USER APPEND',
  allowedTools: ['Read'],
  prePrompt: 'hello there',
  extraArgs: '--verbose'
}

let cwd: string
let createPty: typeof CreatePty
let pty: typeof import('../src/main/pty')

async function writeBoot(global: Record<string, unknown>): Promise<void> {
  await fs.writeFile(
    path.join(h.userDataDir, 'claude-boot.json'),
    JSON.stringify({ version: 2, global, folders: {}, endpoints: [] })
  )
}

/** Wire (or unwire) every argv injector `createPty` composes. */
function wireInjectors(on: boolean): void {
  pty.setHarnuPreambleProvider(() => (on ? 'PREAMBLE' : ''))
  pty.setMcpArgsProvider(() => (on ? [...APP_MCP] : []))
  pty.setScopedMcpArgsProvider(async () => (on ? [...SCOPED_MCP] : []))
  pty.setHookSettingsProvider(() => (on ? HOOK_BLOB : null))
  pty.setBundledSkillsArgsProvider(async (a) => (on ? [...a, ...PLUGIN] : a))
}

const deps = {
  getWindow: () => null,
  runPolicy: (): string[] => []
}

async function spawnOf(
  opts: Record<string, unknown>
): Promise<{ command: string; args: string[]; cwd: unknown }> {
  const before = h.spawns.length
  await createPty({ cwd, cols: 100, rows: 30, ...opts } as Parameters<typeof CreatePty>[0], deps)
  expect(h.spawns.length).toBe(before + 1)
  const s = h.spawns[h.spawns.length - 1]
  return { command: s.command, args: s.args, cwd: s.opts.cwd }
}

/** The `--append-system-prompt` value with the preamble on and the auto-organize line it carries. */
const PREAMBLE_ON = ['PREAMBLE', autoOrganizeLine(false)].join('\n\n')
const APPEND = `${PREAMBLE_ON}${ACCUMULATE_SEP}USER APPEND`

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-launch-argv-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-launch-argv-cwd-'))
  pty = await import('../src/main/pty')
  createPty = pty.createPty
})

beforeEach(() => {
  h.folderDefaultOn = false
  h.armed.clear()
})

describe('default install: no boot config, no injector', () => {
  beforeEach(async () => {
    await writeBoot({})
    wireInjectors(false)
  })

  // T545 C4: Harnu mints every id it launches (ADR-0028 §2), so a new session with no id from
  // the caller gets a fresh one. Before C4 this was a bare `claude` that minted its own.
  it('claude-new without an id gets a minted --session-id', async () => {
    const s = await spawnOf({ kind: 'claude-new' })
    expect(s.command).toBe('/usr/bin/claude')
    expect(s.cwd).toBe(cwd)
    expect(s.args).toHaveLength(2)
    expect(s.args[0]).toBe('--session-id')
    expect(s.args[1]).toMatch(UUID)
  })

  it('claude-new with a minted id', async () => {
    expect((await spawnOf({ kind: 'claude-new', claudeSessionId: MINTED_ID })).args).toEqual([
      '--session-id',
      MINTED_ID
    ])
  })

  it('claude-resume', async () => {
    expect((await spawnOf({ kind: 'claude-resume', claudeSessionId: RESUME_ID })).args).toEqual([
      '--resume',
      RESUME_ID
    ])
  })

  // T545 C4: the copy's id is minted too (`--session-id` after `--fork-session`).
  it('claude-fork', async () => {
    const { args } = await spawnOf({ kind: 'claude-fork', claudeSessionId: RESUME_ID })
    expect(args.slice(0, 4)).toEqual(['--resume', RESUME_ID, '--fork-session', '--session-id'])
    expect(args).toHaveLength(5)
    expect(args[4]).toMatch(UUID)
    expect(args[4]).not.toBe(RESUME_ID)
  })

  it('the folder default arms a new session: a minted --session-id and the orchestrator doc', async () => {
    h.folderDefaultOn = true
    const s = await spawnOf({ kind: 'claude-new' })
    expect(s.args).toHaveLength(4)
    expect(s.args[0]).toBe('--session-id')
    expect(s.args[1]).toMatch(UUID)
    expect(s.args.slice(2)).toEqual(['--append-system-prompt', HARNU_ORCHESTRATOR_DOC])
  })
})

describe('configured: a boot config and every injector', () => {
  beforeEach(async () => {
    await writeBoot(BOOT_GLOBAL)
    wireInjectors(true)
  })

  /** What the boot config contributes after the base, before the injectors. */
  const BOOT = (permissionMode: string): string[] => [
    '--model',
    'sonnet',
    '--effort',
    'high',
    '--permission-mode',
    permissionMode,
    '--append-system-prompt',
    APPEND,
    '--allowedTools',
    'Read',
    '--verbose'
  ]
  const TAIL = ['--settings', HOOK_BLOB, ...PLUGIN, '--', 'hello there']

  it('claude-new (operator), no id: a minted one', async () => {
    const { args } = await spawnOf({ kind: 'claude-new' })
    const minted = args[APP_MCP.length + 1]
    expect(minted).toMatch(UUID)
    expect(args).toEqual([
      ...APP_MCP,
      '--session-id',
      minted,
      ...BOOT('bypassPermissions'),
      ...TAIL
    ])
  })

  it('claude-new (operator), minted id', async () => {
    expect((await spawnOf({ kind: 'claude-new', claudeSessionId: MINTED_ID })).args).toEqual([
      ...APP_MCP,
      '--session-id',
      MINTED_ID,
      ...BOOT('bypassPermissions'),
      ...TAIL
    ])
  })

  it('claude-resume (operator)', async () => {
    expect((await spawnOf({ kind: 'claude-resume', claudeSessionId: RESUME_ID })).args).toEqual([
      ...APP_MCP,
      '--resume',
      RESUME_ID,
      ...BOOT('bypassPermissions'),
      ...TAIL
    ])
  })

  it('claude-fork (operator)', async () => {
    const { args } = await spawnOf({ kind: 'claude-fork', claudeSessionId: RESUME_ID })
    const minted = args[APP_MCP.length + 4]
    expect(minted).toMatch(UUID)
    expect(args).toEqual([
      ...APP_MCP,
      '--resume',
      RESUME_ID,
      '--fork-session',
      '--session-id',
      minted,
      ...BOOT('bypassPermissions'),
      ...TAIL
    ])
  })

  it('claude-resume (agent-controlled): no app MCP, bypass downgraded to manual', async () => {
    expect(
      (
        await spawnOf({
          kind: 'claude-resume',
          claudeSessionId: RESUME_ID,
          agentControlled: true,
          spawnedBy: 'agent'
        })
      ).args
    ).toEqual(['--resume', RESUME_ID, ...BOOT('manual'), ...TAIL])
  })

  // Memory chapter 6, S-2: a child with no step takes the reader's credential and one line naming it.
  it('claude-new (agent-controlled, minted id)', async () => {
    const boot = BOOT('manual')
    boot[7] = `${PREAMBLE_ON}\n\n${READER_SPAWN_LINE}${ACCUMULATE_SEP}USER APPEND`
    expect(
      (
        await spawnOf({
          kind: 'claude-new',
          claudeSessionId: MINTED_ID,
          agentControlled: true,
          spawnedBy: 'agent'
        })
      ).args
    ).toEqual([...SCOPED_MCP, '--session-id', MINTED_ID, ...boot, ...TAIL])
  })

  it('claude-new (agent-controlled, a mission step): the scoped credential first, the step line in the append', async () => {
    const note: PendingSpawn = { role: 'worker', missionId: 'mnt-00000001', stepId: 'stp-1' }
    registerPendingSpawn(cwd, note)
    const s = await spawnOf({
      kind: 'claude-new',
      claudeSessionId: MINTED_ID,
      agentControlled: true,
      spawnedBy: 'agent'
    })
    const boot = BOOT('manual')
    boot[7] = `${PREAMBLE_ON}\n\n${scopedSpawnLine(note)}${ACCUMULATE_SEP}USER APPEND`
    expect(s.args).toEqual([...SCOPED_MCP, '--session-id', MINTED_ID, ...boot, ...TAIL])
  })

  it('claude-new (a card dispatched for a step, not agent-controlled): the scoped credential replaces the app MCP', async () => {
    const note: PendingSpawn = { role: 'worker', missionId: 'mnt-00000002', stepId: 'stp-2' }
    registerPendingSpawn(cwd, note)
    const s = await spawnOf({ kind: 'claude-new', spawnedBy: 'agent' })
    // No id was passed, so the scoped spawn mints one.
    expect(s.args.slice(0, SCOPED_MCP.length)).toEqual(SCOPED_MCP)
    expect(s.args[SCOPED_MCP.length]).toBe('--session-id')
    expect(s.args[SCOPED_MCP.length + 1]).toMatch(UUID)
    const boot = BOOT('bypassPermissions')
    boot[7] = `${PREAMBLE_ON}\n\n${scopedSpawnLine(note)}${ACCUMULATE_SEP}USER APPEND`
    expect(s.args.slice(SCOPED_MCP.length + 2)).toEqual([...boot, ...TAIL])
  })

  it('claude-new (read-only companion): no app MCP, the read-only shape', async () => {
    expect(
      (
        await spawnOf({
          kind: 'claude-new',
          claudeSessionId: MINTED_ID,
          readOnly: true,
          spawnedBy: 'agent'
        })
      ).args
    ).toEqual([
      '--session-id',
      MINTED_ID,
      '--model',
      'sonnet',
      '--effort',
      'high',
      '--permission-mode',
      'plan',
      '--append-system-prompt',
      APPEND,
      '--allowedTools',
      'Read',
      '--disallowedTools',
      'Edit',
      'Write',
      'NotebookEdit',
      '--verbose',
      // The read-only shape drops the pre-prompt, so there is no `--` tail.
      '--settings',
      HOOK_BLOB,
      ...PLUGIN
    ])
  })

  it('claude-resume in a folder that no longer exists runs the notice, not claude', async () => {
    const gone = path.join(cwd, 'gone-folder')
    const s = await spawnOf({ kind: 'claude-resume', claudeSessionId: RESUME_ID, cwd: gone })
    expect(s.command).toBe(process.platform === 'win32' ? s.command : '/bin/sh')
    expect(s.args.slice(2)).toEqual(['sh', gone])
  })

  it('shell: the explicit cmd and args pass through, no injector touches them', async () => {
    expect(await spawnOf({ kind: 'shell', cmd: '/bin/sh', args: ['-c', 'true'] })).toEqual({
      command: '/bin/sh',
      args: ['-c', 'true'],
      cwd
    })
  })
})

// Memory U2: the hook a spawn gets decides whether its session is handed the memory at its start.
describe('what the hook settings provider is told about a spawn', () => {
  const asked: unknown[] = []
  beforeEach(async () => {
    await writeBoot({})
    wireInjectors(false)
    // Earlier cases resume RESUME_ID as an agent's; who started a session is remembered.
    resetSessionRecordsForTest()
    asked.length = 0
    pty.setHookSettingsProvider((opts) => {
      asked.push(opts)
      return null
    })
  })

  it('a session the operator started may be given the memory', async () => {
    await spawnOf({ kind: 'claude-new' })
    await spawnOf({ kind: 'claude-resume', claudeSessionId: RESUME_ID })
    expect(asked).toStrictEqual([
      { role: 'inject', sid: expect.any(String) },
      { role: 'inject', sid: RESUME_ID }
    ])
  })

  it("an agent's session is not", async () => {
    await spawnOf({ kind: 'claude-new', agentControlled: true, spawnedBy: 'agent' })
    await spawnOf({ kind: 'claude-resume', claudeSessionId: RESUME_ID, spawnedBy: 'agent' })
    expect(asked).toStrictEqual([
      { role: 'brief', sid: expect.any(String) },
      { role: 'brief', sid: RESUME_ID }
    ])
  })

  it('a fork says which session it copied', async () => {
    await spawnOf({ kind: 'claude-fork', claudeSessionId: RESUME_ID })
    expect(asked).toStrictEqual([{ role: 'inject', forkOf: RESUME_ID, sid: expect.any(String) }])
  })
})
