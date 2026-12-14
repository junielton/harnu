/**
 * Automations P3 S-6 (AC-14): the automation verbs for sessions.
 *
 * Driven through the REAL `handleToolCall` pipeline (policy snapshot, gate folder, plan, audit,
 * actuate) with a booted Scheduler writing a throwaway `automations.json`. Only `electron`, the
 * folder scan and the pinned projects are stubbed, so a folder can be blocked per test. The
 * confirm verdicts are pinned on the pure `planToolCall`, as for `create_worker`.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({ userDataDir: '', denied: [] as string[] }))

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
  readUserProjects: async (): Promise<unknown> => ({
    projects: h.denied.map((p) => ({ path: p, agentDenied: true }))
  })
}))

import { handleToolCall } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { planToolCall } from '../src/main/mcp/plan-tool-call'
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

async function stored(): Promise<StoredAutomation[]> {
  const text = await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8')
  return (JSON.parse(text) as { automations: StoredAutomation[] }).automations
}

/** The plan's verdict for one call in the default free mode, with nothing blocked. */
function verdictOf(tool: string, input: Record<string, unknown>): string {
  return planToolCall({
    tool,
    input,
    policy: { serverEnabled: true, ask: false, denyFolders: [], knownRoots: [] },
    now: 0
  } as Parameters<typeof planToolCall>[0]).verdict
}

const weekdays = { kind: 'times', days: [1, 2, 3, 4, 5], at: ['08:30'] }

let a = ''
let b = ''
let blocked = ''

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-autoverbs-ud-'))
  a = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-autoverbs-a-'))
  b = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-autoverbs-b-'))
  blocked = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-autoverbs-blocked-'))
  registerScheduler(() => null, {} as unknown as Parameters<typeof registerScheduler>[1])
})

afterAll(() => stopSchedulerTicker())

beforeEach(() => {
  h.denied = []
})

describe('automation verbs (S-6)', () => {
  it('verbs', async () => {
    // create_automation with `times` and 2 folders makes ONE automation.
    const created = await call('create_automation', {
      name: 'Morning plan',
      prompt: 'Plan my morning.',
      folders: [a, b],
      triggers: [weekdays],
      conditions: [{ kind: 'hours', from: '07:00', to: '10:00' }]
    })
    expect(created.ok).toBe(true)
    const id = created.id as string
    const mine = (await stored()).filter((x) => x.id === id)
    expect(mine).toHaveLength(1)
    expect(mine[0]!.folders).toEqual([a, b])
    expect(mine[0]!.triggers).toEqual([weekdays])
    expect(mine[0]!.conditions).toEqual([{ kind: 'hours', from: '07:00', to: '10:00' }])
    expect(mine[0]!.ifMissed).toBe('run-once')
    expect(mine[0]!.enabled).toBe(true)
    expect(mine[0]!.origin.by).toBe('session')

    // list_automations sees it, with one entry per project and its next time.
    const listed = await call('list_automations', {})
    const row = (listed.automations as Array<Record<string, unknown>>).find((r) => r.id === id)!
    expect(row.kind).toBe('automation')
    expect(row.triggers).toEqual([weekdays])
    expect(row.ifMissed).toBe('run-once')
    const projects = row.projects as Array<Record<string, unknown>>
    expect(projects.map((p) => p.folderAlias)).toEqual([path.basename(a), path.basename(b)])
    expect(typeof projects[0]!.nextRunAt).toBe('number')

    // update_automation merges, and keeps what it was not told to change.
    const updated = await call('update_automation', { id, set: { name: 'Morning plan v2' } })
    expect(updated.ok).toBe(true)
    const after = (await stored()).find((x) => x.id === id)!
    expect(after.name).toBe('Morning plan v2')
    expect(after.folders).toEqual([a, b])
    expect(after.triggers).toEqual([weekdays])

    // `act` or network confirms; observe runs free.
    const base = { name: 'n', prompt: 'p', folders: [a], triggers: [weekdays] }
    expect(verdictOf('create_automation', { ...base, folder: a })).toBe('allow')
    expect(verdictOf('create_automation', { ...base, folder: a, mode: 'act' })).toBe('confirm')
    expect(verdictOf('create_automation', { ...base, folder: a, allowNetwork: true })).toBe(
      'confirm'
    )
    expect(verdictOf('update_automation', { id, folder: a, set: { mode: 'act' } })).toBe('confirm')
    expect(verdictOf('update_automation', { id, folder: a, set: { prompt: 'x' } })).toBe('confirm')
    expect(verdictOf('update_automation', { id, folder: a, set: { allowNetwork: true } })).toBe(
      'confirm'
    )
    // The verb cannot see the current mode, so new projects always confirm: an act or network
    // automation must not reach a folder the operator never named.
    expect(verdictOf('update_automation', { id, folder: a, set: { folders: [a, b] } })).toBe(
      'confirm'
    )
    expect(verdictOf('update_automation', { id, folder: a, set: { enabled: false } })).toBe('allow')
    expect(verdictOf('delete_automation', { id, folder: a })).toBe('confirm')

    // A blocked folder anywhere in `folders` refuses the whole call, by name.
    h.denied = [blocked]
    const before = (await stored()).length
    const refused = await call('create_automation', { ...base, folders: [a, blocked] })
    expect(refused.error).toBe('FOLDER_NOT_ALLOWED')
    expect(String(refused.message)).toContain(blocked)
    expect((await stored()).length).toBe(before)

    // ... and so does one that `set.folders` would add.
    const widened = await call('update_automation', { id, set: { folders: [a, b, blocked] } })
    expect(widened.error).toBe('FOLDER_NOT_ALLOWED')
    expect(String(widened.message)).toContain(blocked)
    expect((await stored()).find((x) => x.id === id)!.folders).toEqual([a, b])
    h.denied = []

    // A trigger or condition kind that does not run is refused by name (P5 S-5 opened the event
    // kinds; `mcp-automation-verbs-events.test.ts` covers them).
    const event = await call('create_automation', {
      ...base,
      triggers: [{ kind: 'webhook' }]
    })
    expect(String(event.error)).toContain('TRIGGER_NOT_AVAILABLE')
    expect(String(event.error)).toContain('interval')
    expect(String(event.error)).toContain('times')
    const cond = await call('create_automation', {
      ...base,
      conditions: [{ kind: 'weather' }]
    })
    expect(String(cond.error)).toContain('CONDITION_NOT_AVAILABLE')
    expect(String(cond.error)).toContain('hours')

    // 13 times and a malformed time are refused with a readable reason.
    const thirteen = Array.from({ length: 13 }, (_, i) => `${String(i + 8).padStart(2, '0')}:00`)
    const many = await call('create_automation', {
      ...base,
      triggers: [{ kind: 'times', days: [1], at: thirteen }]
    })
    expect(String(many.error)).toContain('BAD_ARGS')
    const badTime = await call('create_automation', {
      ...base,
      triggers: [{ kind: 'times', days: [1], at: ['8:30'] }]
    })
    expect(String(badTime.error)).toContain('BAD_ARGS')

    // create_worker answers `deprecated`; list_workers rows carry `kind`.
    const worker = await call('create_worker', {
      folder: a,
      name: 'Old style',
      prompt: 'Check.',
      everyMinutes: 30
    })
    expect(worker.ok).toBe(true)
    expect(worker.deprecated).toBe('use create_automation')
    const workers = (await call('list_workers', {})).workers as Array<Record<string, unknown>>
    expect(workers.length).toBeGreaterThan(0)
    for (const w of workers) expect(w.kind).toBe('automation')

    // update_worker on an automation without an interval is refused by name.
    const notInterval = await call('update_worker', { id, set: { everyMinutes: 5 } })
    expect(String(notInterval.error ?? notInterval.message)).toContain('NOT_AN_INTERVAL')

    // delete_automation reaches a days-and-times automation (it confirms, so drive the handler).
    const gone = body(
      await def('delete_automation').handler!({ id }, {
        folder: a,
        folders: [],
        denyFolders: [],
        bridge: undefined
      } as unknown as Parameters<NonNullable<(typeof WIRED_TOOLS)[number]['handler']>>[1])
    )
    expect(gone.ok).toBe(true)
    expect((await stored()).some((x) => x.id === id)).toBe(false)
  })
})
