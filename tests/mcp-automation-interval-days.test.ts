/**
 * Automations P4, step "Interval triggers take days" (ac-4): the automation verbs accept and return
 * `days` on an interval trigger, store an every-day interval with no days, and refuse an empty or
 * out-of-range list with BAD_ARGS, the way they refuse a bad `times` trigger.
 *
 * Driven through the REAL `handleToolCall` pipeline with a booted Scheduler writing a throwaway
 * `automations.json`, as `mcp-automation-verbs.test.ts` does.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({ userDataDir: '' }))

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
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [] })
}))

import { handleToolCall } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { toolByName } from '../src/main/mcp/tool-catalog'
import { registerScheduler, stopSchedulerTicker } from '../src/main/scheduler-shell'
import type { StoredAutomation } from '../src/main/automations/store'

const def = (op: string): (typeof WIRED_TOOLS)[number] => {
  const found = WIRED_TOOLS.find((t) => t.op === op)
  if (!found) throw new Error(`no verb ${op}`)
  return found
}

function body(res: CallToolResult): Record<string, unknown> {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text content')
  try {
    return JSON.parse(first.text)
  } catch {
    return { error: first.text }
  }
}

const call = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> =>
  body(await handleToolCall(def(op), args))

async function stored(id: string): Promise<StoredAutomation> {
  const text = await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8')
  return (JSON.parse(text) as { automations: StoredAutomation[] }).automations.find(
    (x) => x.id === id
  )!
}

const WEEKDAYS = [1, 2, 3, 4, 5]
let folder = ''

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-interval-days-ud-'))
  folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-interval-days-a-'))
  registerScheduler(() => null, {} as unknown as Parameters<typeof registerScheduler>[1])
})

afterAll(() => stopSchedulerTicker())

const create = (triggers: unknown[], name = 'PR sweep'): Promise<Record<string, unknown>> =>
  call('create_automation', { name, prompt: 'Look at my PRs.', folders: [folder], triggers })

describe('ac-4: agent verbs accept and return days on an interval trigger', () => {
  it('create_automation stores the days and answers with them; list_automations returns them', async () => {
    const created = await create([{ kind: 'interval', everyMinutes: 30, days: [5, 1, 2, 3, 4] }])
    expect(created.ok).toBe(true)
    const id = created.id as string
    const expected = [{ kind: 'interval', everyMinutes: 30, days: WEEKDAYS }]
    expect(created.triggers).toEqual(expected)
    expect((await stored(id)).triggers).toEqual(expected)

    const listed = await call('list_automations', {})
    const mine = (listed.automations as Array<Record<string, unknown>>).find((a) => a.id === id)
    expect(mine?.triggers).toEqual(expected)
  })

  it('update_automation sets and clears the days; all seven are stored as none', async () => {
    const id = (await create([{ kind: 'interval', everyMinutes: 30 }], 'Sweep 2')).id as string
    expect((await stored(id)).triggers).toEqual([{ kind: 'interval', everyMinutes: 30 }])

    const weekends = await call('update_automation', {
      id,
      set: { triggers: [{ kind: 'interval', everyMinutes: 60, days: [6, 0] }] }
    })
    expect(weekends.triggers).toEqual([{ kind: 'interval', everyMinutes: 60, days: [0, 6] }])
    expect((await stored(id)).triggers).toEqual([
      { kind: 'interval', everyMinutes: 60, days: [0, 6] }
    ])

    const every = await call('update_automation', {
      id,
      set: { triggers: [{ kind: 'interval', everyMinutes: 60, days: [0, 1, 2, 3, 4, 5, 6] }] }
    })
    expect(every.triggers).toEqual([{ kind: 'interval', everyMinutes: 60 }])
    const plain = (await stored(id)).triggers[0] as object
    expect(Object.keys(plain)).toEqual(['kind', 'everyMinutes'])
  })

  it.each([
    ['an empty list', []],
    ['a day out of range', [1, 7]],
    ['a negative day', [-1]],
    ['a day that is not whole', [2.5]],
    ['a day twice', [1, 1]],
    ['not a list', 'weekdays']
  ])('refuses %s with BAD_ARGS', async (_name, days) => {
    const refused = await create([{ kind: 'interval', everyMinutes: 30, days }], 'Refused')
    expect(String(refused.error)).toContain('BAD_ARGS')
    expect(String(refused.error)).toContain('an interval trigger takes days')
  })

  it('the catalog tells the agent an interval takes days', () => {
    for (const name of ['create_automation', 'update_automation']) {
      const tool = toolByName(name)
      expect(tool, name).toBeDefined()
      expect(String(tool!.description), name).toMatch(/kind: 'interval', everyMinutes, days\?/)
    }
  })
})
