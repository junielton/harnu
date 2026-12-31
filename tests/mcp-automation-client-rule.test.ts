/**
 * T545 D6 review fixes: the client rule on automations.
 *
 * - An edit is judged on the state its write commits, so an edit that lands between another edit's
 *   check and its write cannot leave an automation its client cannot run (an act automation on
 *   Copilot).
 * - A create_automation / update_automation / create_worker / update_worker call the client cannot
 *   run is refused BEFORE a confirm is raised: the operator is never asked about a call that fails.
 *
 * Against the real scheduler shell, store, `automations:*` channels and `handleToolCall` pipeline,
 * with Copilot turned on through the real flag loader. Only the Copilot CLI lookup is stubbed (its
 * help pages are the pinned fixtures), so no process runs; it can be held, to order two edits.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  userDataDir: '',
  /** While set, the Copilot CLI lookup waits for it. */
  hold: null as Promise<void> | null,
  holds: 0,
  /** Folders pinned in the sidebar: the known roots "Ask before agent actions" confines calls to. */
  pinned: [] as string[],
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return []
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: never[]) => Promise<unknown>): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../src/main/claude-cli', () => ({ resolveClaudePath: async () => null }))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({
    projects: h.pinned.map((p) => ({ path: p }))
  })
}))
vi.mock('../src/main/providers/copilot/cli', () => ({
  resolveCopilotPath: async () => {
    if (h.hold) {
      h.holds++
      await h.hold
    }
    return '/usr/local/bin/copilot'
  },
  resolveCopilotVersion: async () => '1.0.124'
}))
vi.mock('../src/main/spawn-runner', async (orig) => {
  const real = (await orig()) as Record<string, unknown>
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const fixture = (name: string): string =>
    readFileSync(join(__dirname, 'fixtures/copilot', name), 'utf8')
  return {
    ...real,
    runFile: async (bin: string, args: string[]) => {
      if (bin !== '/usr/local/bin/copilot') throw new Error(`no ${bin} in tests`)
      if (args.join(' ') === '--help') return { stdout: fixture('help-1.0.124.txt'), stderr: '' }
      if (args.join(' ') === 'plugin --help')
        return { stdout: fixture('help-plugin-1.0.124.txt'), stderr: '' }
      throw new Error(`unexpected copilot ${args.join(' ')}`)
    }
  }
})

type Shell = typeof import('../src/main/scheduler-shell')
type Server = typeof import('../src/main/mcp/server')
type Tools = (typeof import('../src/main/mcp/tool-handlers'))['WIRED_TOOLS']

let shell: Shell
let server: Server
let tools: Tools
let folder = ''
const park = vi.fn(() => ({ kind: 'denied', outcome: { reason: 'test' } }))

async function boot(): Promise<void> {
  vi.resetModules()
  h.ipc.clear()
  const flags = await import('../src/main/experimental-clients')
  await flags.loadExperimentalClients(async () => ['copilot'], {})
  shell = await import('../src/main/scheduler-shell')
  const { registerAutomationsIpc } = await import('../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerAutomationsIpc(() => null)
  await shell.whenSchedulerLoaded()
  server = await import('../src/main/mcp/server')
  await server.registerMcpServer(() => null, {
    bridge: { dispatch: async () => ({}) } as never,
    confirm: { park, rejectAll: () => {} } as never
  })
  tools = (await import('../src/main/mcp/tool-handlers')).WIRED_TOOLS
}

const save = <T>(draft: Record<string, unknown>): Promise<T> =>
  h.ipc.get('automations:save')!(null, draft as never) as Promise<T>

async function stored(): Promise<Array<Record<string, unknown>>> {
  const text = await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8')
  return (JSON.parse(text) as { automations: Array<Record<string, unknown>> }).automations
}

const text = (res: CallToolResult): string => {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

const callTool = (op: string, args: Record<string, unknown>): Promise<CallToolResult> =>
  server.handleToolCall(
    tools.find((t) => t.op === op)!,
    args
  )

const weekdays = { kind: 'times', days: [1, 2, 3, 4, 5], at: ['08:30'] }

beforeEach(async () => {
  h.hold = null
  h.holds = 0
  park.mockClear()
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-client-rule-ud-'))
  folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-client-rule-repo-'))
  h.pinned = [folder]
  await boot()
})

afterEach(async () => {
  shell.stopSchedulerTicker()
  await server.closeMcpServer()
})

describe('an automation edit is judged on the state its write commits (T545 D6)', () => {
  it('an agent moving it to Copilot after the dialog made it act is refused, and act stays on the default client', async () => {
    const created = await save<Record<string, unknown>>({
      name: 'watch',
      triggers: [{ kind: 'interval', everyMinutes: 30 }],
      do: { kind: 'prompt', prompt: 'look' },
      folders: [folder]
    })
    const id = created.id as string

    // The agent's edit reads the automation (observe, default client) and waits on Copilot's lookup.
    let release!: () => void
    h.hold = new Promise<void>((r) => (release = r))
    const agent = shell.updateAutomationForAgent({
      id,
      set: { provider: 'copilot', model: 'auto' }
    })
    await vi.waitFor(() => expect(h.holds).toBe(1))

    // Meanwhile the operator's dialog makes it an act automation, on the default client.
    await save({ ...created, mode: 'act' })
    expect((await stored())[0]).toMatchObject({ id, mode: 'act' })

    // The agent's write now meets an act automation: Copilot cannot run it.
    release()
    await expect(agent).rejects.toThrow(/^ACT_NOT_SUPPORTED: /)
    const after = (await stored())[0]!
    expect(after).toMatchObject({ id, mode: 'act' })
    expect(after).not.toHaveProperty('provider')
  })
})

describe('a call its client cannot run is refused before a confirm (T545 D6)', () => {
  const base = {
    name: 'Morning PRs',
    prompt: 'check the PRs',
    triggers: [weekdays],
    provider: 'copilot',
    model: 'auto'
  }

  it('create_automation on Copilot with mode act or a system prompt: refused, no confirm', async () => {
    const act = await callTool('create_automation', { ...base, folders: [folder], mode: 'act' })
    expect(act.isError).toBe(true)
    expect(text(act)).toMatch(/^ACT_NOT_SUPPORTED: /)

    const sys = await callTool('create_automation', {
      ...base,
      folders: [folder],
      systemPrompt: 'Be brief.'
    })
    expect(sys.isError).toBe(true)
    expect(text(sys)).toMatch(/^SYSTEM_PROMPT_NOT_SUPPORTED: /)

    expect(park).not.toHaveBeenCalled()
    await expect(stored()).rejects.toThrow()
  })

  it('a Copilot call that can succeed still asks the operator (allowNetwork)', async () => {
    await callTool('create_automation', { ...base, folders: [folder], allowNetwork: true })
    expect(park).toHaveBeenCalledTimes(1)
  })

  it('update_automation that would leave act or a system prompt on Copilot: refused, no confirm', async () => {
    const created = JSON.parse(
      text(await callTool('create_automation', { ...base, folders: [folder] }))
    ) as Record<string, unknown>
    expect(created).toMatchObject({ ok: true, provider: 'copilot' })
    const id = created.id as string
    const before = await stored()

    const act = await callTool('update_automation', { id, set: { mode: 'act' } })
    expect(text(act)).toMatch(/^ACT_NOT_SUPPORTED: /)
    const sys = await callTool('update_automation', { id, set: { systemPrompt: 'Be brief.' } })
    expect(text(sys)).toMatch(/^SYSTEM_PROMPT_NOT_SUPPORTED: /)
    const move = await callTool('update_automation', {
      id,
      set: { provider: 'copilot', model: 'auto', prompt: 'look again', mode: 'act' }
    })
    expect(text(move)).toMatch(/^ACT_NOT_SUPPORTED: /)

    expect(park).not.toHaveBeenCalled()
    expect(await stored()).toEqual(before)
  })

  it('create_worker and update_worker on Copilot in act: refused, no confirm', async () => {
    const worker = { folder, name: 'watcher', prompt: 'check the PRs', everyMinutes: 30 }
    const created = await callTool('create_worker', {
      ...worker,
      provider: 'copilot',
      model: 'auto',
      mode: 'act'
    })
    expect(text(created)).toMatch(/^ACT_NOT_SUPPORTED: /)

    const ok = JSON.parse(
      text(await callTool('create_worker', { ...worker, provider: 'copilot', model: 'auto' }))
    ) as Record<string, unknown>
    expect(ok).toMatchObject({ ok: true, provider: 'copilot' })
    const flipped = await callTool('update_worker', { id: ok.id, set: { mode: 'act' } })
    expect(text(flipped)).toMatch(/^ACT_NOT_SUPPORTED: /)

    expect(park).not.toHaveBeenCalled()
  })
})

describe('review fixes, second round (T545 D6)', () => {
  const base = {
    name: 'Morning PRs',
    prompt: 'check the PRs',
    triggers: [weekdays],
    provider: 'copilot',
    model: 'auto'
  }

  /** An automation on the default client, made by the dialog. */
  const onClaude = (): Promise<Record<string, unknown>> =>
    save<Record<string, unknown>>({
      name: 'watch',
      triggers: [{ kind: 'interval', everyMinutes: 30 }],
      do: { kind: 'prompt', prompt: 'look' },
      folders: [folder]
    })

  /** Put automation `id` on `provider` behind every rule's back, as a concurrent edit would. */
  const moveTo = (id: string, provider: string | undefined): Promise<void> =>
    shell.rewriteAutomations((all) =>
      all
        .filter((a) => a.id === id)
        .map((a) => {
          const next = { ...a, model: provider ? 'auto' : 'haiku' }
          if (provider) next.provider = provider
          else delete next.provider
          return next
        })
    )

  afterEach(() => shell._setBeforeJudgedAttemptForTest(null))

  it('an automation deleted between two attempts of an edit is WORKER_NOT_FOUND, not a crash', async () => {
    const id = (await onClaude()).id as string
    shell._setBeforeJudgedAttemptForTest(async (attempt) => {
      if (attempt === 0) await moveTo(id, 'copilot')
      if (attempt === 1) await shell.deleteAutomation(id)
    })
    await expect(shell.updateAutomationForAgent({ id, set: { name: 'renamed' } })).rejects.toThrow(
      /^WORKER_NOT_FOUND: /
    )
  })

  it('an edit that keeps meeting another client is refused CLIENT_CHANGED, on both paths', async () => {
    const created = await onClaude()
    const id = created.id as string
    shell._setBeforeJudgedAttemptForTest(async (attempt) =>
      moveTo(id, attempt % 2 === 0 ? 'copilot' : undefined)
    )
    await expect(shell.updateAutomationForAgent({ id, set: { name: 'renamed' } })).rejects.toThrow(
      /^CLIENT_CHANGED: /
    )
    const err = await save({ ...created, name: 'renamed' }).catch((e: unknown) => e)
    const { clientRefusalCode } = await import('../src/renderer/src/lib/scheduler-client')
    expect(clientRefusalCode(err)).toBe('CLIENT_CHANGED')
  })

  it('update_worker is judged on the state its write commits too', async () => {
    const created = await onClaude()
    const id = created.id as string
    let release!: () => void
    h.hold = new Promise<void>((r) => (release = r))
    const agent = shell.updateWorkerForAgent({ id, set: { provider: 'copilot', model: 'auto' } })
    await vi.waitFor(() => expect(h.holds).toBe(1))
    await save({ ...created, mode: 'act' })
    release()
    await expect(agent).rejects.toThrow(/^ACT_NOT_SUPPORTED: /)
    const after = (await stored())[0]!
    expect(after).toMatchObject({ id, mode: 'act' })
    expect(after).not.toHaveProperty('provider')
  })

  it('a call refused before the confirm writes how it ended in the audit log', async () => {
    const { getAuditLog } = await import('../src/main/mcp/audit-log')
    await callTool('create_automation', { ...base, folders: [folder], mode: 'act' })
    const last = getAuditLog().at(-1)!
    expect(last).toMatchObject({
      tool: 'create_automation',
      verdict: 'deny',
      result: 'CONFIRM_CLIENT_REFUSED'
    })
  })

  it('a read-only store answers read-only on the MCP path, before the client rule', async () => {
    shell.stopSchedulerTicker()
    await server.closeMcpServer()
    await fs.writeFile(
      path.join(h.userDataDir, 'automations.json'),
      JSON.stringify({ version: 2, automations: [] })
    )
    await boot()
    const res = await callTool('create_automation', { ...base, folders: [folder], mode: 'act' })
    expect(text(res)).toMatch(/version 2, which this Harnu does not know/)
    expect(text(res)).not.toMatch(/ACT_NOT_SUPPORTED/)
    expect(park).not.toHaveBeenCalled()
  })

  it('a trigger kind that does not run answers that, before the client rule', async () => {
    const res = await callTool('create_automation', {
      ...base,
      folders: [folder],
      triggers: [{ kind: 'event', on: 'pr-opened' }],
      mode: 'act'
    })
    expect(text(res)).toMatch(/^TRIGGER_NOT_AVAILABLE/)
    expect(park).not.toHaveBeenCalled()
  })

  it('a Claude act call still asks the operator, and so does any call under "Ask before agent actions"', async () => {
    await callTool('create_automation', {
      ...base,
      provider: 'claude',
      model: 'haiku',
      folders: [folder],
      mode: 'act'
    })
    expect(park).toHaveBeenCalledTimes(1)

    const prefs = await import('../src/main/mcp/prefs')
    await prefs.writeMcpAsk(true)
    try {
      await callTool('create_automation', {
        ...base,
        provider: 'claude',
        model: 'haiku',
        folders: [folder]
      })
      expect(park).toHaveBeenCalledTimes(2)
    } finally {
      await prefs.writeMcpAsk(false)
    }
  })

  it('the grant and always-allow paths never reach the pre-confirm check', async () => {
    // The verbs it judges are neither grantable nor always-allowable, so those paths never carry them.
    const { MCP_TOOLS } = await import('../src/main/mcp/tool-catalog')
    for (const op of ['create_worker', 'update_worker', 'create_automation', 'update_automation']) {
      const def = MCP_TOOLS.find((t) => t.op === op)!
      expect(def.grantable ?? false).toBe(false)
      expect(def.alwaysAllowable ?? false).toBe(false)
    }
    // And a verb that is runs under ask mode without a confirm, by grant or by always-allow.
    const prefs = await import('../src/main/mcp/prefs')
    await prefs.writeMcpAsk(true)
    try {
      const { createGrant } = await import('../src/main/mcp/grant-registry')
      createGrant({ goal: 'test', folders: [folder], verbs: ['notify'], budget: 5, ttlMinutes: 10 })
      const byGrant = await callTool('notify', { folder, title: 'by grant' })
      expect(byGrant.isError ?? false).toBe(false)

      const other = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-client-rule-allow-'))
      h.pinned.push(other)
      await fs.mkdir(path.join(other, '.claude'))
      await fs.writeFile(
        path.join(other, '.claude', 'settings.local.json'),
        JSON.stringify({ permissions: { allow: ['mcp__harnu__notify'] } })
      )
      const byRule = await callTool('notify', { folder: other, title: 'always allowed' })
      expect(byRule.isError ?? false).toBe(false)
      expect(park).not.toHaveBeenCalled()
    } finally {
      await prefs.writeMcpAsk(false)
    }
  })
})
