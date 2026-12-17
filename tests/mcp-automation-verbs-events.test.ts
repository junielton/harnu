/**
 * Automations P5 S-5: the automation verbs take event triggers and conditions, and refuse what R-10
 * and § Verbs and form refuse.
 *
 * Driven through the REAL `handleToolCall` pipeline with a booted Scheduler writing a throwaway
 * `automations.json`, as `mcp-automation-verbs.test.ts` does. The projects are real folders: one is
 * a git repo whose origin is on github.com, one is a git repo with no remote, one is not a repo.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { execFileSync } from 'node:child_process'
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
import { planToolCall } from '../src/main/mcp/plan-tool-call'
import {
  registerScheduler,
  rewriteAutomations,
  stopSchedulerTicker
} from '../src/main/scheduler-shell'
import { appendRun } from '../src/main/scheduler-store'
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

/** The handler alone, for a call that confirms (an act automation) in the pipeline. */
const drive = async (
  op: string,
  args: Record<string, unknown>,
  folder: string
): Promise<Record<string, unknown>> =>
  body(
    await def(op).handler!(args, {
      folder,
      folders: [],
      denyFolders: [],
      bridge: undefined
    } as unknown as Parameters<NonNullable<(typeof WIRED_TOOLS)[number]['handler']>>[1])
  )

/** The plan's verdict and refusal for one call in the default free mode. */
function planOf(
  tool: string,
  input: Record<string, unknown>
): { verdict: string; reason?: string } {
  const p = planToolCall({
    tool,
    input,
    policy: { serverEnabled: true, ask: false, denyFolders: [], knownRoots: [] },
    now: 0
  } as Parameters<typeof planToolCall>[0]) as { verdict: string; reason?: string; error?: string }
  return { verdict: p.verdict, reason: JSON.stringify(p) }
}

async function stored(): Promise<StoredAutomation[]> {
  const text = await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8')
  return (JSON.parse(text) as { automations: StoredAutomation[] }).automations
}

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

const opened = { kind: 'pr', on: 'opened' }
const people = { kind: 'people', logins: ['octocat', 'hubot'] }

let gh = ''
let local = ''
let plain = ''
let outside = ''

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-s5-ud-'))
  gh = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-s5-gh-'))
  git(gh, 'init', '-q')
  git(gh, 'remote', 'add', 'origin', 'https://github.com/org/example-web.git')
  local = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-s5-local-'))
  git(local, 'init', '-q')
  plain = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-s5-plain-'))
  outside = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-s5-outside-'))
  await fs.symlink(outside, path.join(plain, 'away'))
  registerScheduler(() => null, {} as unknown as Parameters<typeof registerScheduler>[1])
})

afterAll(() => stopSchedulerTicker())

describe('event triggers and conditions (S-5)', () => {
  it('saves a PR trigger with its conditions in a project on GitHub', async () => {
    const created = await call('create_automation', {
      name: 'Review what opens',
      prompt: 'Review it.',
      folders: [gh],
      triggers: [{ ...opened, mine: false, extra: 'dropped' }],
      conditions: [
        people,
        { kind: 'not-draft' },
        { kind: 'branch', glob: 'main' },
        { kind: 'label', name: 'ready', has: true }
      ]
    })
    expect(created.ok).toBe(true)
    const saved = (await stored()).find((a) => a.id === created.id)!
    expect(saved.triggers).toEqual([{ kind: 'pr', on: 'opened', mine: false }])
    expect(saved.conditions).toEqual([
      { kind: 'people', logins: ['octocat', 'hubot'] },
      { kind: 'not-draft' },
      { kind: 'branch', glob: 'main' },
      { kind: 'label', name: 'ready', has: true }
    ])
  })

  it('saves the local triggers anywhere, with no GitHub remote', async () => {
    const created = await call('create_automation', {
      name: 'Local things',
      prompt: 'Look.',
      folders: [plain],
      triggers: [
        { kind: 'session', on: 'stopped' },
        { kind: 'mission', on: 'step-done' },
        { kind: 'card', on: 'moved', to: 'review' },
        { kind: 'file', path: 'docs/notes.md' }
      ],
      conditions: [{ kind: 'paths', globs: ['docs/**'] }]
    })
    expect(created.ok).toBe(true)
    const saved = (await stored()).find((a) => a.id === created.id)!
    expect(saved.triggers).toEqual([
      { kind: 'session', on: 'stopped' },
      { kind: 'mission', on: 'step-done' },
      { kind: 'card', on: 'moved', to: 'review' },
      { kind: 'file', path: 'docs/notes.md' }
    ])
  })

  it('refuses a PR trigger in a repo with no remote TRIGGER_NOT_AVAILABLE, naming the project', async () => {
    const before = (await stored()).length
    const r = await call('create_automation', {
      name: 'n',
      prompt: 'p',
      folders: [gh, local],
      triggers: [opened]
    })
    expect(String(r.error)).toContain('TRIGGER_NOT_AVAILABLE')
    expect(String(r.error)).toContain(local)
    expect(String(r.error)).toContain('GitHub remote')
    expect((await stored()).length).toBe(before)
  })

  it('refuses an issue trigger in a folder that is not a repo', async () => {
    const r = await call('create_automation', {
      name: 'n',
      prompt: 'p',
      folders: [plain],
      triggers: [{ kind: 'issue', on: 'opened' }]
    })
    expect(String(r.error)).toContain('TRIGGER_NOT_AVAILABLE')
    expect(String(r.error)).toContain(plain)
  })

  it('refuses Make changes with a PR trigger and no people before any confirm (AC-9)', () => {
    const p = planOf('create_automation', {
      name: 'n',
      prompt: 'p',
      folders: [gh],
      folder: gh,
      triggers: [opened],
      mode: 'act'
    })
    expect(p.verdict).toBe('deny')
    expect(p.reason).toContain('TRIGGER_NEEDS_PEOPLE')
  })

  it('still confirms Make changes with a PR trigger and people', () => {
    const p = planOf('create_automation', {
      name: 'n',
      prompt: 'p',
      folders: [gh],
      folder: gh,
      triggers: [opened],
      conditions: [people],
      mode: 'act'
    })
    expect(p.verdict).toBe('confirm')
  })

  it('refuses update_automation turning a PR automation to Make changes with no people', async () => {
    const created = await call('create_automation', {
      name: 'Watch PRs',
      prompt: 'Look.',
      folders: [gh],
      triggers: [opened]
    })
    expect(created.ok).toBe(true)
    const r = await drive('update_automation', { id: created.id, set: { mode: 'act' } }, gh)
    expect(String(r.error)).toContain('TRIGGER_NEEDS_PEOPLE')
    expect((await stored()).find((a) => a.id === created.id)!.mode).toBe('observe')
    const ok = await drive(
      'update_automation',
      { id: created.id, set: { mode: 'act', conditions: [people] } },
      gh
    )
    expect(ok.ok).toBe(true)
    expect((await stored()).find((a) => a.id === created.id)!.mode).toBe('act')
  })

  it('refuses update_worker turning an interval + PR reply automation to Make changes with no people', async () => {
    const created = await call('create_automation', {
      name: 'Watch replies',
      prompt: 'Look.',
      folders: [gh],
      triggers: [
        { kind: 'interval', everyMinutes: 30 },
        { kind: 'pr', on: 'reply' }
      ]
    })
    expect(created.ok).toBe(true)
    const r = await drive('update_worker', { id: created.id, set: { mode: 'act' } }, gh)
    expect(String(r.error)).toContain('TRIGGER_NEEDS_PEOPLE')
    expect((await stored()).find((a) => a.id === created.id)!.mode).toBe('observe')
  })

  it('refuses update_automation adding a repo with no remote to a PR automation', async () => {
    const created = await call('create_automation', {
      name: 'Watch more',
      prompt: 'Look.',
      folders: [gh],
      triggers: [opened]
    })
    const r = await drive(
      'update_automation',
      { id: created.id, set: { folders: [gh, local] } },
      gh
    )
    expect(String(r.error)).toContain('TRIGGER_NOT_AVAILABLE')
    expect((await stored()).find((a) => a.id === created.id)!.folders).toEqual([gh])
  })

  it('refuses update_automation adding a condition the stored triggers do not offer', async () => {
    const created = await call('create_automation', {
      name: 'Sessions',
      prompt: 'Look.',
      folders: [plain],
      triggers: [{ kind: 'session', on: 'failed' }]
    })
    const r = await call('update_automation', { id: created.id, set: { conditions: [people] } })
    expect(String(r.error)).toContain('CONDITION_NOT_AVAILABLE')
  })

  it('refuses failed-times and paths with a PR trigger CONDITION_NOT_AVAILABLE', async () => {
    const failed = await call('create_automation', {
      name: 'n',
      prompt: 'p',
      folders: [gh],
      triggers: [opened],
      conditions: [{ kind: 'failed-times', n: 3 }]
    })
    expect(String(failed.error)).toContain('CONDITION_NOT_AVAILABLE')
    const paths = await call('create_automation', {
      name: 'n',
      prompt: 'p',
      folders: [gh],
      triggers: [opened],
      conditions: [{ kind: 'paths', globs: ['src/**'] }]
    })
    expect(String(paths.error)).toContain('CONDITION_NOT_AVAILABLE')
  })

  it('refuses a malformed event trigger or condition BAD_ARGS', async () => {
    const base = { name: 'n', prompt: 'p', folders: [gh] }
    for (const bad of [
      { triggers: [{ kind: 'pr', on: 'closed' }] },
      { triggers: [{ kind: 'pr', on: 'opened', mine: 'yes' }] },
      { triggers: [{ kind: 'session', on: 'exited' }] },
      { triggers: [{ kind: 'card', on: 'moved', to: '' }] },
      { triggers: [{ kind: 'card', on: 'moved', to: 'shipped' }] },
      { triggers: [{ kind: 'card', on: 'moved', to: 'Review' }] },
      { triggers: [opened], conditions: [{ kind: 'people', logins: [] }] },
      { triggers: [opened], conditions: [{ kind: 'people', logins: ['not a login'] }] },
      { triggers: [opened], conditions: [{ kind: 'label', name: 'x' }] }
    ]) {
      const r = await call('create_automation', { ...base, ...bad })
      expect(String(r.error), JSON.stringify(bad)).toContain('BAD_ARGS')
    }
  })

  it('refuses a file path that leaves the project BAD_ARGS, also through a symlink', async () => {
    const base = { name: 'n', prompt: 'p', folders: [plain] }
    for (const p of ['../elsewhere', '/etc/hosts']) {
      const r = await call('create_automation', { ...base, triggers: [{ kind: 'file', path: p }] })
      expect(String(r.error), p).toContain('BAD_ARGS')
    }
    const linked = await call('create_automation', {
      ...base,
      triggers: [{ kind: 'file', path: 'away/notes.md' }]
    })
    expect(String(linked.error)).toContain('BAD_ARGS')
    expect(String(linked.error)).toContain('away/notes.md')
  })

  it('list_automations shows the last run trigger line, the queue and the many-events mark', async () => {
    const created = await call('create_automation', {
      name: 'Listed',
      prompt: 'Look.',
      folders: [gh],
      triggers: [opened]
    })
    const id = created.id as string
    // What the engine would have written: a crowded queue and a run it started from an event.
    const queue = Array.from({ length: 21 }, (_, i) => ({
      subject: `pr:org/example-web#${i}`,
      key: `k${i}`,
      line: 'Trigger: PR opened',
      also: [],
      at: 1,
      closesAt: 2,
      ...(i < 16 ? { held: true as const } : {})
    }))
    await rewriteAutomations((all) =>
      all
        .filter((a) => a.id === id)
        .map((a) => ({
          ...a,
          perFolder: { [gh]: { failureStreak: 0, seenKeys: [], queue, manyEvents: { since: 1 } } }
        }))
    )
    await appendRun({
      workerId: id,
      folder: gh,
      startedAt: 5,
      endedAt: 6,
      durationMs: 1,
      status: 'ok',
      result: '',
      terminalReason: '',
      numTurns: 1,
      costUsd: 0,
      tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
      denials: [],
      trigger: { key: 'k', line: 'Trigger: PR opened · org/example-web#7 · 4be1c02' }
    } as Parameters<typeof appendRun>[0])
    const listed = await call('list_automations', {})
    const row = (listed.automations as Array<Record<string, unknown>>).find((r) => r.id === id)!
    expect(row.lastRun).toMatchObject({
      status: 'ok',
      trigger: 'Trigger: PR opened · org/example-web#7 · 4be1c02'
    })
    const [project] = row.projects as Array<Record<string, unknown>>
    expect(project.queued).toBe(21)
    expect(project.manyEvents).toEqual({ since: 1, held: 16 })
  })
})
