/**
 * Automations P3 (T25-2, T25-3): what the automation verbs answer by name, driven through the
 * handlers with a booted Scheduler.
 *
 * `automations.json` here is from a newer Harnu (version 2), so the store opens read-only and every
 * save must be refused `AUTOMATIONS_READ_ONLY`, with the file left as it was. The event-trigger
 * refusal is asserted on the handler itself: the plan step shares `automationKindRefusal` with it,
 * so a test through the whole pipeline would still pass if the handler dropped its own check.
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

import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { registerScheduler, stopSchedulerTicker } from '../src/main/scheduler-shell'

type Ctx = Parameters<NonNullable<(typeof WIRED_TOOLS)[number]['handler']>>[1]

const ctx = (folder: string): Ctx =>
  ({ folder, folders: [], denyFolders: [], bridge: undefined }) as unknown as Ctx

/** One verb's handler, called as the pipeline calls it once the plan allowed the call. */
async function drive(
  op: string,
  args: Record<string, unknown>,
  folder: string
): Promise<CallToolResult> {
  const def = WIRED_TOOLS.find((t) => t.op === op)
  if (!def?.handler) throw new Error(`no handler for ${op}`)
  return def.handler(args, ctx(folder))
}

function text(res: CallToolResult): string {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text content')
  return first.text
}

const file = (): string => path.join(h.userDataDir, 'automations.json')
const weekdays = { kind: 'times', days: [1, 2, 3, 4, 5], at: ['08:30'] }
const existing = {
  id: 'auto-1',
  name: 'From a newer Harnu',
  enabled: true,
  folders: ['/org/www'],
  triggers: [{ kind: 'interval', everyMinutes: 30 }],
  do: { kind: 'prompt', prompt: 'look' }
}

let folder = ''
let before = ''

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-autoverbs-ro-ud-'))
  folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-autoverbs-ro-'))
  before = JSON.stringify({ version: 2, automations: [existing] }, null, 2) + '\n'
  await fs.writeFile(file(), before, 'utf8')
  registerScheduler(() => null, {} as unknown as Parameters<typeof registerScheduler>[1])
})

afterAll(() => stopSchedulerTicker())

describe('automation verbs on a read-only store (T25-2)', () => {
  it('refuses create, update and delete AUTOMATIONS_READ_ONLY and leaves the file alone', async () => {
    const created = await drive(
      'create_automation',
      { name: 'n', prompt: 'p', folders: [folder], triggers: [weekdays] },
      folder
    )
    expect(created.isError).toBe(true)
    expect(text(created)).toContain('AUTOMATIONS_READ_ONLY')
    expect(text(created)).toContain('version 2')

    const updated = await drive(
      'update_automation',
      { id: existing.id, set: { name: 'renamed' } },
      folder
    )
    expect(updated.isError).toBe(true)
    expect(text(updated)).toContain('AUTOMATIONS_READ_ONLY')

    const deleted = await drive('delete_automation', { id: existing.id }, folder)
    expect(deleted.isError).toBe(true)
    expect(text(deleted)).toContain('AUTOMATIONS_READ_ONLY')

    expect(await fs.readFile(file(), 'utf8')).toBe(before)
  })

  it('still lists what it can read, and says why it cannot save', async () => {
    const listed = JSON.parse(text(await drive('list_automations', {}, folder))) as {
      automations: Array<{ id: string }>
      readOnly?: string
    }
    expect(listed.automations.map((a) => a.id)).toEqual([existing.id])
    expect(listed.readOnly).toContain('version 2')
  })
})

describe('the handlers refuse a kind that is not available, by name (T25-3)', () => {
  const base = { name: 'n', prompt: 'p', folders: ['/org/www'], triggers: [weekdays] }

  it('create_automation refuses a trigger kind that does not run TRIGGER_NOT_AVAILABLE, naming what is available', async () => {
    const res = await drive(
      'create_automation',
      { ...base, triggers: [{ kind: 'webhook' }] },
      folder
    )
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('TRIGGER_NOT_AVAILABLE')
    expect(text(res)).toContain('interval')
    expect(text(res)).toContain('times')
  })

  it('create_automation refuses an inherited-property kind TRIGGER_NOT_AVAILABLE instead of throwing', async () => {
    for (const kind of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const res = await drive(
        'create_automation',
        { ...base, triggers: [{ kind, on: 'x' }] },
        folder
      )
      expect(res.isError, kind).toBe(true)
      expect(text(res), kind).toContain('TRIGGER_NOT_AVAILABLE')
    }
  })

  it('update_automation refuses a trigger kind that does not run the same way', async () => {
    const res = await drive(
      'update_automation',
      { id: existing.id, set: { triggers: [{ kind: 'webhook' }] } },
      folder
    )
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('TRIGGER_NOT_AVAILABLE')
  })

  it('create_automation refuses a condition kind it does not evaluate CONDITION_NOT_AVAILABLE', async () => {
    const res = await drive(
      'create_automation',
      { ...base, conditions: [{ kind: 'weather' }] },
      folder
    )
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('CONDITION_NOT_AVAILABLE')
    expect(text(res)).toContain('hours')
  })
})
