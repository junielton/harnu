/**
 * T545 D6: a tick runs on its worker's client. The shell asks the adapter for the process
 * (`runHeadless` with a `TickPlan`) instead of building a `claude` argv itself, so a default-client
 * worker spawns exactly what it always did and a Copilot worker spawns `copilot -p` under its exact
 * allowlist. A worker whose client was turned off, or can no longer run it, is skipped without
 * counting as a failure (plan D-8).
 *
 * The registry is stubbed at its module seam; the adapters themselves are the real ones with their
 * binaries pinned, so the argv each one returns is the production translation.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import type { AgentAdapter, CapabilityManifest, ClientInfo } from '../src/shared/agent-adapter'
import type { Worker } from '../src/main/scheduler-core'

const h = vi.hoisted(() => ({
  spawn: vi.fn(),
  ipcHandlers: new Map<string, (e: unknown, ...args: never[]) => Promise<unknown>>(),
  userDataDir: '',
  copilotEnabled: true,
  copilotManifestPatch: {} as Record<string, unknown>,
  copilotCommand: '/usr/local/bin/copilot' as string | null,
  claudeManifestPatch: {} as Record<string, unknown>,
  stageCalls: 0,
  companionCalls: 0
}))

vi.mock('../src/main/spawn-runner', () => ({ spawnChild: h.spawn, runFile: vi.fn() }))
vi.mock('../src/main/hook-bridge', () => ({ hookSettingsBlobJson: () => null }))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, cb: (e: unknown, ...args: never[]) => Promise<unknown>) =>
      h.ipcHandlers.set(ch, cb)
  },
  app: { getPath: () => h.userDataDir },
  BrowserWindow: class {}
}))
vi.mock('../src/main/bundled-skills', () => ({
  stageSkillsForFolder: vi.fn(async () => null),
  stageSkillsForTick: vi.fn(async () => {
    h.stageCalls++
    return { staged: null, rejected: [] }
  })
}))
vi.mock('../src/main/adapter-registry', async () => {
  const { createClaudeAdapter, CLAUDE_MANIFEST_DEFAULTS, CLAUDE_CLIENT_STATICS } =
    await import('../src/main/providers/claude/adapter')
  const { createCopilotAdapter, COPILOT_MANIFEST_DEFAULTS, COPILOT_CLIENT_STATICS } =
    await import('../src/main/providers/copilot/adapter')
  const claude = createClaudeAdapter({
    resolveCommand: async () => '/usr/bin/claude',
    resolveVersion: async () => null
  })
  const copilot = createCopilotAdapter({
    resolveCommand: async () => h.copilotCommand,
    resolveVersion: async () => '1.0.124'
  })
  const manifests = (): Record<string, CapabilityManifest> => ({
    claude: {
      ...CLAUDE_MANIFEST_DEFAULTS,
      cliVersion: '2.1.292',
      ...h.claudeManifestPatch
    } as CapabilityManifest,
    copilot: {
      ...COPILOT_MANIFEST_DEFAULTS,
      cliVersion: '1.0.124',
      ...h.copilotManifestPatch
    } as CapabilityManifest
  })
  const adapters: Record<string, AgentAdapter> = { claude, copilot }
  const statics: Record<string, { displayName: string }> = {
    claude: CLAUDE_CLIENT_STATICS,
    copilot: COPILOT_CLIENT_STATICS
  }
  return {
    adapterExists: (p: string) => p in adapters,
    unsupportedReason: () => null,
    adapterFor: (p = 'claude') => {
      if (!(p in adapters) || (p === 'copilot' && !h.copilotEnabled))
        throw new Error(`No adapter for provider "${p}"`)
      return adapters[p]
    },
    probeManifest: async (p: string) => manifests()[p],
    clientInfos: (): ClientInfo[] =>
      (['claude', 'copilot'] as const).map(
        (p) =>
          ({
            provider: p,
            ...statics[p],
            experimental: p === 'copilot',
            enabled: p === 'claude' || h.copilotEnabled,
            enabledAfterRestart: true,
            installed: true,
            cliVersion: null,
            manifest: manifests()[p]
          }) as ClientInfo
      )
  }
})

class FakeChild extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  kill = vi.fn()
}

const bridge = { dispatch: vi.fn(async () => undefined) }

let shell: typeof import('../src/main/scheduler-shell')

beforeEach(async () => {
  vi.resetModules()
  h.ipcHandlers.clear()
  h.spawn.mockReset()
  h.copilotEnabled = true
  h.copilotManifestPatch = {}
  h.copilotCommand = '/usr/local/bin/copilot'
  h.claudeManifestPatch = {}
  bridge.dispatch.mockClear()
  h.stageCalls = 0
  h.userDataDir = mkdtempSync(join(realTmpdir(), 'harnu-scheduler-client-'))
  shell = await import('../src/main/scheduler-shell')
  shell.setSchedulerCompanionProvider(async () => {
    h.companionCalls++
    return null
  })
  h.companionCalls = 0
  shell.registerScheduler(() => null, bridge as never)
})

afterEach(() => {
  rmSync(h.userDataDir, { recursive: true, force: true })
})

/** Automations P4: Run now is `runAutomationNow`, the door `automations:runNow` calls. */
const runNow = (id: string): Promise<string[]> => shell.runAutomationNow(id)

async function create(over: Record<string, unknown> = {}): Promise<Worker> {
  const { worker } = await shell.createWorkerForAgent({
    folder: h.userDataDir,
    name: 'watcher',
    prompt: 'check the PRs',
    everyMinutes: 30,
    mode: 'observe',
    ...over
  } as never)
  return worker
}

async function runNowAndWaitForSpawn(id: string): Promise<FakeChild> {
  const child = new FakeChild()
  h.spawn.mockReturnValue(child)
  await runNow(id)
  await vi.waitFor(() => {
    if (h.spawn.mock.calls.length === 0) throw new Error('not spawned yet')
  })
  return child
}

async function runsFor(id: string): Promise<Array<{ status: string; result: string }>> {
  const { loadRuns } = await import('../src/main/scheduler-store')
  return loadRuns(id)
}

/**
 * T545 D6 on automations: an automation create_automation made on Copilot, with several projects and a
 * days-and-times trigger, runs on Copilot in each of its folders, and is skipped in each while
 * Copilot is off.
 */
describe('a Copilot automation with several projects (T545 D6)', () => {
  const weekdays = { kind: 'times' as const, days: [1, 2, 3, 4, 5], at: ['08:30'] }

  async function createOnCopilot(): Promise<{ id: string; folders: string[] }> {
    const folders = [
      mkdtempSync(join(h.userDataDir, 'proj-a-')),
      mkdtempSync(join(h.userDataDir, 'proj-b-'))
    ]
    const { automation } = await shell.createAutomationForAgent({
      name: 'Morning PRs',
      prompt: 'check the PRs',
      folders,
      triggers: [weekdays],
      provider: 'copilot',
      model: 'auto'
    })
    expect(automation).toMatchObject({ provider: 'copilot', model: 'auto', triggers: [weekdays] })
    return { id: automation.id, folders }
  }

  it('Run now spawns Copilot once per folder, in that folder', async () => {
    const { id, folders } = await createOnCopilot()
    h.spawn.mockImplementation(() => new FakeChild())
    expect(await runNow(id)).toEqual(folders)
    await vi.waitFor(() => {
      if (h.spawn.mock.calls.length < 2) throw new Error('not spawned yet')
    })
    const calls = h.spawn.mock.calls as Array<[string, string[], { cwd?: string }]>
    expect(calls).toHaveLength(2)
    expect(calls.map(([command]) => command)).toEqual([
      '/usr/local/bin/copilot',
      '/usr/local/bin/copilot'
    ])
    expect(calls.map(([, , opts]) => opts.cwd).sort()).toEqual([...folders].sort())
  })

  it('while Copilot is off, each folder is skipped and nothing spawns', async () => {
    const { id } = await createOnCopilot()
    h.copilotEnabled = false
    await runNow(id)
    await vi.waitFor(async () => {
      if ((await runsFor(id)).length < 2) throw new Error('not both runs yet')
    })
    expect(h.spawn).not.toHaveBeenCalled()
    const runs = await runsFor(id)
    expect(runs.map((r) => r.status)).toEqual(['skipped', 'skipped'])
    for (const r of runs) expect(r.result).toContain('Copilot CLI is off')
  })
})

describe('a tick runs on its worker client (T545 D6)', () => {
  it('a default-client worker spawns the binary, argv and env it always did', async () => {
    const w = await create()
    await runNowAndWaitForSpawn(w.id)
    const { tickArgv } = await import('../src/main/scheduler-core')
    const [command, args, opts] = h.spawn.mock.calls[0] as [string, string[], { env?: unknown }]
    expect(command).toBe('/usr/bin/claude')
    // Automations P5 S-2: the run is born with its own session id, minted by the shell.
    const sessionId = args[args.indexOf('--session-id') + 1]
    expect(args).toEqual(tickArgv(w, { askResult: true, sessionId }))
    // Exactly what the pre-D6 tick passed: no override, or the inherited spawn token stripped.
    const { tickEnv } = await import('../src/main/companion/spawn-inject')
    expect(opts.env).toEqual(tickEnv(process.env, null))
  })

  it('a Copilot worker spawns copilot -p under the exact allowlist, auto-update off', async () => {
    const w = await create({ provider: 'copilot', model: 'claude-haiku-4.5' })
    await runNowAndWaitForSpawn(w.id)
    const [command, args, opts] = h.spawn.mock.calls[0] as [
      string,
      string[],
      { env?: Record<string, string> }
    ]
    expect(command).toBe('/usr/local/bin/copilot')
    // Automations P4's `result:` instruction closes the prompt: Copilot has no system-prompt flag.
    const { RESULT_INSTRUCTION } = await import('../src/main/scheduler-core')
    expect(args[0]).toBe(`--prompt=check the PRs\n\n${RESULT_INSTRUCTION}`)
    expect(args[args.indexOf('--available-tools') + 1]).toBe('view,grep,glob,skill')
    expect(opts.env?.COPILOT_AUTO_UPDATE).toBe('false')
  })

  it("a Copilot tick stages no Harnu skills and asks for no companion mod (they are Claude Code's)", async () => {
    const w = await create({ provider: 'copilot', model: 'auto', prompt: 'run /harnu:status' })
    h.stageCalls = 0
    await runNowAndWaitForSpawn(w.id)
    expect(h.stageCalls).toBe(0)
    expect(h.companionCalls).toBe(0)
  })

  it('a worker whose client was turned off is skipped, not failed, and stays enabled', async () => {
    const w = await create({ provider: 'copilot', model: 'auto' })
    h.copilotEnabled = false
    await runNow(w.id)
    await vi.waitFor(async () => {
      if ((await runsFor(w.id)).length === 0) throw new Error('no run yet')
    })
    expect(h.spawn).not.toHaveBeenCalled()
    const [run] = await runsFor(w.id)
    expect(run.status).toBe('skipped')
    expect(run.result).toContain('Copilot CLI is off')
    const { automations } = await shell.readAutomations()
    const stored = automations.find((x) => x.id === w.id)!
    expect(stored.enabled).toBe(true)
    expect(stored.perFolder[w.folder]?.failureStreak ?? 0).toBe(0)
  })

  it('a Copilot worker whose CLI is not installed is skipped, not failed (plan D-8)', async () => {
    const w = await create({ provider: 'copilot', model: 'auto' })
    h.copilotCommand = null
    await runNow(w.id)
    await vi.waitFor(async () => {
      if ((await runsFor(w.id)).length === 0) throw new Error('no run yet')
    })
    expect(h.spawn).not.toHaveBeenCalled()
    const [run] = await runsFor(w.id)
    expect(run.status).toBe('skipped')
    expect(run.result).toContain('Copilot CLI is not installed')
    const { automations } = await shell.readAutomations()
    const stored = automations.find((x) => x.id === w.id)!
    expect(stored.perFolder[w.folder]?.failureStreak ?? 0).toBe(0)
  })

  it('a worker whose client lost its exact allowlist is skipped, never run wider', async () => {
    const w = await create({ provider: 'copilot', model: 'auto' })
    h.copilotManifestPatch = { toolRestrictionExact: false }
    await runNow(w.id)
    await vi.waitFor(async () => {
      if ((await runsFor(w.id)).length === 0) throw new Error('no run yet')
    })
    expect(h.spawn).not.toHaveBeenCalled()
    expect((await runsFor(w.id))[0].status).toBe('skipped')
  })

  it('a Copilot tick on a failed probe records a CLIENT_UNCHECKED error and starts nothing', async () => {
    const w = await create({ provider: 'copilot', model: 'auto' })
    h.copilotManifestPatch = { toolRestrictionExact: false, unchecked: 'probe-failed' }
    await runNow(w.id)
    await vi.waitFor(async () => {
      if ((await runsFor(w.id)).length === 0) throw new Error('no run yet')
    })
    expect(h.spawn).not.toHaveBeenCalled()
    const [run] = await runsFor(w.id)
    expect(run.status).toBe('error')
    expect(run.result).toContain('CLIENT_UNCHECKED')
    expect(run.result).toContain('could not check')
  })

  it('a Copilot tick on a CLI that is not installed is still skipped (plan D-8)', async () => {
    const w = await create({ provider: 'copilot', model: 'auto' })
    h.copilotManifestPatch = {
      cliVersion: null,
      toolRestrictionExact: false,
      unchecked: 'not-installed'
    }
    await runNow(w.id)
    await vi.waitFor(async () => {
      if ((await runsFor(w.id)).length === 0) throw new Error('no run yet')
    })
    expect(h.spawn).not.toHaveBeenCalled()
    const [run] = await runsFor(w.id)
    expect(run.status).toBe('skipped')
    expect(run.result).toContain('not installed')
  })

  it('creating or saving a Copilot observe worker on an unchecked probe is refused CLIENT_UNCHECKED', async () => {
    h.copilotManifestPatch = { toolRestrictionExact: false, unchecked: 'probe-failed' }
    await expect(create({ provider: 'copilot', model: 'auto' })).rejects.toThrow(
      /^CLIENT_UNCHECKED: /
    )
    h.copilotManifestPatch = {}
    const w = await create({ provider: 'copilot', model: 'auto' })
    h.copilotManifestPatch = { toolRestrictionExact: false, unchecked: 'probe-failed' }
    await expect(
      shell.updateWorkerForAgent({ id: w.id, set: { model: 'claude-haiku-4.5' } } as never)
    ).rejects.toThrow(/^CLIENT_UNCHECKED: /)
    const { automations } = await shell.readAutomations()
    expect(automations.find((x) => x.id === w.id)!.model).toBe('auto')
  })

  it('a skip the operator did not ask for raises one notice, not one per tick', async () => {
    // A Claude release that drops a declared flag would otherwise stall every worker silently.
    const w = await create()
    h.claudeManifestPatch = { toolRestrictionExact: false }
    await runNow(w.id)
    await vi.waitFor(async () => {
      if ((await runsFor(w.id)).length < 1) throw new Error('no run yet')
    })
    await runNow(w.id)
    await vi.waitFor(async () => {
      if ((await runsFor(w.id)).length < 2) throw new Error('no second run yet')
    })
    expect((await runsFor(w.id)).every((r) => r.status === 'skipped')).toBe(true)
    const notices = bridge.dispatch.mock.calls.filter((c) => c[0] === 'notify.push')
    expect(notices).toHaveLength(1)
    expect(notices[0][1]).toMatchObject({
      descriptionKey: 'scheduler.notice.clientSkipped',
      params: expect.objectContaining({ client: 'Claude Code' })
    })
  })

  it('turning the client off yourself raises no notice', async () => {
    const w = await create({ provider: 'copilot', model: 'auto' })
    h.copilotEnabled = false
    await runNow(w.id)
    await vi.waitFor(async () => {
      if ((await runsFor(w.id)).length === 0) throw new Error('no run yet')
    })
    expect(bridge.dispatch.mock.calls.filter((c) => c[0] === 'notify.push')).toHaveLength(0)
  })
})
