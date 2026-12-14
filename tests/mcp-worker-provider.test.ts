/**
 * T545 D6: `create_worker`, `update_worker` and `list_workers` carry `provider`, the client a worker
 * runs on. Against the real scheduler shell and store, booted as production does, with Copilot turned
 * on through the real flag loader. Only the Copilot CLI lookup is stubbed, so no process runs.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({ userDataDir: '', appPath: '', copilotInstalled: true }))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.appPath
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

// A Copilot CLI 1.0.124 the probe can check, by construction: its help pages are the pinned
// fixtures, so no process runs. `copilotInstalled: false` takes it off the PATH.
vi.mock('../src/main/providers/copilot/cli', () => ({
  resolveCopilotPath: async () => (h.copilotInstalled ? '/usr/local/bin/copilot' : null),
  resolveCopilotVersion: async () => (h.copilotInstalled ? '1.0.124' : null)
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

type Payload = Record<string, unknown>
type Handler = (
  args: Record<string, unknown>,
  ctx: Record<string, unknown>
) => Promise<{
  content: Array<{ type: string; text?: string }>
  isError?: boolean
}>

function textOf(res: { content: Array<{ type: string; text?: string }> }): string {
  return res.content[0]?.text ?? ''
}

let stopTicker: (() => void) | null = null
let folder: string
const baseCtx = { folders: [], denyFolders: [], bridge: undefined }

async function boot(clients: string[]): Promise<Record<string, Handler>> {
  vi.resetModules()
  const flags = await import('../src/main/experimental-clients')
  await flags.loadExperimentalClients(async () => clients, {})
  const handlers = await import('../src/main/mcp/tool-handlers')
  const shell = await import('../src/main/scheduler-shell')
  shell.registerScheduler(() => null, {} as never)
  stopTicker = shell.stopSchedulerTicker
  const byOp = (op: string): Handler =>
    handlers.WIRED_TOOLS.find((t) => t.op === op)!.handler! as Handler
  return {
    create: byOp('create_worker'),
    update: byOp('update_worker'),
    list: byOp('list_workers'),
    createAutomation: byOp('create_automation'),
    updateAutomation: byOp('update_automation'),
    listAutomations: byOp('list_automations')
  }
}

/** Automations P3: every worker is stored as an automation, in `automations.json`. */
async function stored(): Promise<Array<Record<string, unknown>>> {
  const text = await fs
    .readFile(path.join(h.userDataDir, 'automations.json'), 'utf8')
    .catch(() => '')
  return text
    ? (JSON.parse(text) as { automations: Array<Record<string, unknown>> }).automations
    : []
}

const BASE = { name: 'watcher', prompt: 'check the PRs', everyMinutes: 30 }

beforeEach(async () => {
  h.copilotInstalled = true
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-wp-ud-'))
  h.appPath = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-wp-app-'))
  folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-wp-repo-'))
})

afterEach(() => {
  stopTicker?.()
  stopTicker = null
})

describe('create_worker with provider (T545 D6)', () => {
  it('no provider: stored without the field, and the ACK says the default client', async () => {
    const { create } = await boot([])
    const res = await create({ folder, ...BASE }, { ...baseCtx, folder })
    const p = JSON.parse(textOf(res)) as Payload
    expect(p.ok).toBe(true)
    expect(p.provider).toBe('claude')
    expect(Object.keys((await stored())[0])).not.toContain('provider')
  })

  it('CLIENT_DISABLED while the client is off, and nothing is written', async () => {
    const { create } = await boot([])
    const res = await create(
      { folder, ...BASE, provider: 'copilot', model: 'auto' },
      { ...baseCtx, folder }
    )
    expect(res.isError).toBe(true)
    expect(textOf(res)).toMatch(/^CLIENT_DISABLED/)
    expect(await stored()).toEqual([])
  })

  it('UNKNOWN_PROVIDER for a client Harnu does not ship', async () => {
    const { create } = await boot([])
    const res = await create(
      { folder, ...BASE, provider: 'nope', model: 'x' },
      { ...baseCtx, folder }
    )
    expect(textOf(res)).toMatch(/^UNKNOWN_PROVIDER/)
  })

  it('ACT_NOT_SUPPORTED for an act worker on Copilot', async () => {
    const { create } = await boot(['copilot'])
    const res = await create(
      { folder, ...BASE, provider: 'copilot', model: 'auto', mode: 'act' },
      { ...baseCtx, folder }
    )
    expect(textOf(res)).toMatch(/^ACT_NOT_SUPPORTED/)
    expect(await stored()).toEqual([])
  })

  it('MODEL_REQUIRED without a model, MODEL_NOT_RECOGNIZED for a Claude alias', async () => {
    const { create } = await boot(['copilot'])
    expect(
      textOf(await create({ folder, ...BASE, provider: 'copilot' }, { ...baseCtx, folder }))
    ).toMatch(/^MODEL_REQUIRED/)
    expect(
      textOf(
        await create(
          { folder, ...BASE, provider: 'copilot', model: 'haiku' },
          { ...baseCtx, folder }
        )
      )
    ).toMatch(/^MODEL_NOT_RECOGNIZED/)
    expect(await stored()).toEqual([])
  })

  it('CLIENT_UNCHECKED when Harnu could not check the Copilot CLI, and nothing is written', async () => {
    h.copilotInstalled = false
    const { create } = await boot(['copilot'])
    const res = await create(
      { folder, ...BASE, provider: 'copilot', model: 'auto' },
      { ...baseCtx, folder }
    )
    expect(res.isError).toBe(true)
    expect(textOf(res)).toMatch(/^CLIENT_UNCHECKED: .*not installed/)
    expect(await stored()).toEqual([])
  })

  it('an unchecked client is probed again: once the CLI is installed, the same create succeeds', async () => {
    h.copilotInstalled = false
    const { create } = await boot(['copilot'])
    const args = { folder, ...BASE, provider: 'copilot', model: 'auto' }
    expect(textOf(await create(args, { ...baseCtx, folder }))).toMatch(/^CLIENT_UNCHECKED/)
    expect(await stored()).toEqual([])

    h.copilotInstalled = true
    const p = JSON.parse(textOf(await create(args, { ...baseCtx, folder }))) as Payload
    expect(p).toMatchObject({ ok: true, provider: 'copilot', mode: 'observe', enabled: true })
    expect((await stored())[0]).toMatchObject({ provider: 'copilot', model: 'auto' })
  })

  it('creates an enabled observe worker on Copilot', async () => {
    const { create, list } = await boot(['copilot'])
    const p = JSON.parse(
      textOf(
        await create(
          { folder, ...BASE, provider: 'copilot', model: 'auto' },
          { ...baseCtx, folder }
        )
      )
    ) as Payload
    expect(p).toMatchObject({ ok: true, provider: 'copilot', mode: 'observe', enabled: true })
    expect((await stored())[0]).toMatchObject({ provider: 'copilot', model: 'auto' })
    const rows = JSON.parse(textOf(await list({}, { ...baseCtx, folder }))) as {
      workers: Payload[]
    }
    expect(rows.workers[0].provider).toBe('copilot')
  })

  it('a /skill mention on a Copilot worker is reported: its ticks stage no Harnu skills', async () => {
    const { create } = await boot(['copilot'])
    const p = JSON.parse(
      textOf(
        await create(
          { folder, ...BASE, prompt: 'run /harnu:status', provider: 'copilot', model: 'auto' },
          { ...baseCtx, folder }
        )
      )
    ) as Payload
    expect(String(p.warning)).toContain('harnu:status')
  })
})

describe('update_worker with provider (T545 D6)', () => {
  it('moving a worker to Copilot needs a model in the same set', async () => {
    const { create, update } = await boot(['copilot'])
    const { id } = JSON.parse(textOf(await create({ folder, ...BASE }, { ...baseCtx, folder })))
    expect(textOf(await update({ id, set: { provider: 'copilot' } }, {}))).toMatch(
      /^MODEL_REQUIRED/
    )
    expect((await stored())[0].provider).toBeUndefined()
    const ok = JSON.parse(
      textOf(await update({ id, set: { provider: 'copilot', model: 'auto' } }, {}))
    ) as Payload
    expect(ok.provider).toBe('copilot')
    expect((await stored())[0]).toMatchObject({ provider: 'copilot', model: 'auto' })
  })

  it('an act worker cannot move to Copilot', async () => {
    const { create, update } = await boot(['copilot'])
    const { id } = JSON.parse(
      textOf(await create({ folder, ...BASE, mode: 'act' }, { ...baseCtx, folder }))
    )
    expect(textOf(await update({ id, set: { provider: 'copilot', model: 'auto' } }, {}))).toMatch(
      /^ACT_NOT_SUPPORTED/
    )
  })

  it('moving back to the default client stores no field', async () => {
    const { create, update } = await boot(['copilot'])
    const { id } = JSON.parse(
      textOf(
        await create(
          { folder, ...BASE, provider: 'copilot', model: 'auto' },
          { ...baseCtx, folder }
        )
      )
    )
    await update({ id, set: { provider: 'claude', model: 'haiku' } }, {})
    expect(Object.keys((await stored())[0])).not.toContain('provider')
  })

  it('moving back to the default client needs a model too, so a Copilot name never reaches claude', async () => {
    const { create, update } = await boot(['copilot'])
    const { id } = JSON.parse(
      textOf(
        await create(
          { folder, ...BASE, provider: 'copilot', model: 'auto' },
          { ...baseCtx, folder }
        )
      )
    )
    expect(textOf(await update({ id, set: { provider: 'claude' } }, {}))).toMatch(/^MODEL_REQUIRED/)
    expect((await stored())[0]).toMatchObject({ provider: 'copilot', model: 'auto' })
  })

  it('a worker whose client was turned off can still be paused', async () => {
    const { create } = await boot(['copilot'])
    const { id } = JSON.parse(
      textOf(
        await create(
          { folder, ...BASE, provider: 'copilot', model: 'auto' },
          { ...baseCtx, folder }
        )
      )
    )
    stopTicker?.()
    const { update } = await boot([])
    const res = JSON.parse(textOf(await update({ id, set: { enabled: false } }, {}))) as Payload
    expect(res.ok).toBe(true)
    expect(res.enabled).toBe(false)
  })
})

const EVERY_30 = [{ kind: 'interval', everyMinutes: 30 }]
const TIMES = [{ kind: 'times', days: [1, 3], at: ['09:00'] }]

describe('create_automation and update_automation with provider (T545 D6 on automations)', () => {
  it('no provider: stored without the field, and the ACK and the list say the default client', async () => {
    const { createAutomation, listAutomations } = await boot([])
    const p = JSON.parse(
      textOf(
        await createAutomation(
          { name: 'a', prompt: 'check', folders: [folder], triggers: EVERY_30 },
          { ...baseCtx, folder }
        )
      )
    ) as Payload
    expect(p).toMatchObject({ ok: true, provider: 'claude' })
    expect(Object.keys((await stored())[0])).not.toContain('provider')
    const rows = JSON.parse(textOf(await listAutomations({}, { ...baseCtx, folder }))) as {
      automations: Payload[]
    }
    expect(rows.automations[0].provider).toBe('claude')
  })

  it('creates a days-and-times observe automation on Copilot, and lists its client', async () => {
    const { createAutomation, listAutomations } = await boot(['copilot'])
    const p = JSON.parse(
      textOf(
        await createAutomation(
          {
            name: 'a',
            prompt: 'check',
            folders: [folder],
            triggers: TIMES,
            provider: 'copilot',
            model: 'auto'
          },
          { ...baseCtx, folder }
        )
      )
    ) as Payload
    expect(p).toMatchObject({ ok: true, provider: 'copilot', mode: 'observe', enabled: true })
    expect((await stored())[0]).toMatchObject({ provider: 'copilot', model: 'auto' })
    const rows = JSON.parse(textOf(await listAutomations({}, { ...baseCtx, folder }))) as {
      automations: Payload[]
    }
    expect(rows.automations[0].provider).toBe('copilot')
  })

  it('refuses what the client cannot run, before anything is written', async () => {
    const { createAutomation } = await boot(['copilot'])
    const base = { name: 'a', prompt: 'check', folders: [folder], triggers: TIMES }
    const ctx = { ...baseCtx, folder }
    expect(textOf(await createAutomation({ ...base, provider: 'copilot' }, ctx))).toMatch(
      /^MODEL_REQUIRED/
    )
    expect(
      textOf(await createAutomation({ ...base, provider: 'copilot', model: 'haiku' }, ctx))
    ).toMatch(/^MODEL_NOT_RECOGNIZED/)
    expect(
      textOf(
        await createAutomation({ ...base, provider: 'copilot', model: 'auto', mode: 'act' }, ctx)
      )
    ).toMatch(/^ACT_NOT_SUPPORTED/)
    expect(
      textOf(
        await createAutomation(
          { ...base, provider: 'copilot', model: 'auto', systemPrompt: 'be brief' },
          ctx
        )
      )
    ).toMatch(/^SYSTEM_PROMPT_NOT_SUPPORTED/)
    expect(await stored()).toEqual([])
  })

  it('CLIENT_DISABLED while the client is off; CLIENT_UNCHECKED when its CLI was not checked', async () => {
    const base = {
      name: 'a',
      prompt: 'check',
      folders: [folder],
      triggers: EVERY_30,
      provider: 'copilot',
      model: 'auto'
    }
    const off = await boot([])
    expect(textOf(await off.createAutomation(base, { ...baseCtx, folder }))).toMatch(
      /^CLIENT_DISABLED/
    )
    stopTicker?.()
    h.copilotInstalled = false
    const on = await boot(['copilot'])
    expect(textOf(await on.createAutomation(base, { ...baseCtx, folder }))).toMatch(
      /^CLIENT_UNCHECKED/
    )
    expect(await stored()).toEqual([])
  })

  it('a move to another client needs a model in the same set, both ways', async () => {
    const { createAutomation, updateAutomation } = await boot(['copilot'])
    const { id } = JSON.parse(
      textOf(
        await createAutomation(
          { name: 'a', prompt: 'check', folders: [folder], triggers: EVERY_30 },
          { ...baseCtx, folder }
        )
      )
    )
    expect(textOf(await updateAutomation({ id, set: { provider: 'copilot' } }, {}))).toMatch(
      /^MODEL_REQUIRED/
    )
    expect((await stored())[0].provider).toBeUndefined()
    const moved = JSON.parse(
      textOf(await updateAutomation({ id, set: { provider: 'copilot', model: 'auto' } }, {}))
    ) as Payload
    expect(moved.provider).toBe('copilot')
    expect(textOf(await updateAutomation({ id, set: { provider: 'claude' } }, {}))).toMatch(
      /^MODEL_REQUIRED/
    )
    await updateAutomation({ id, set: { provider: 'claude', model: 'haiku' } }, {})
    expect(Object.keys((await stored())[0])).not.toContain('provider')
  })

  it('an edit that leaves the client, mode, model and system prompt alone is never refused', async () => {
    const { createAutomation } = await boot(['copilot'])
    const { id } = JSON.parse(
      textOf(
        await createAutomation(
          {
            name: 'a',
            prompt: 'check',
            folders: [folder],
            triggers: EVERY_30,
            provider: 'copilot',
            model: 'auto'
          },
          { ...baseCtx, folder }
        )
      )
    )
    stopTicker?.()
    const { updateAutomation } = await boot([])
    const res = JSON.parse(
      textOf(await updateAutomation({ id, set: { name: 'renamed', enabled: false } }, {}))
    ) as Payload
    expect(res).toMatchObject({ ok: true, name: 'renamed', enabled: false, provider: 'copilot' })
  })
})
