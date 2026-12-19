/**
 * T90 S-1: the run ledger. A run's file tool writes, shell calls and verb calls are recorded under its
 * automation and project, and judged against an event's probes (spec
 * `docs/specs/2026-12-18-automation-self-trigger-guard/spec.md`, AC-1 to AC-3).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  OWN_RUN_TAIL_MS,
  RETAIN_AFTER_END_MS,
  SHELL_SLACK_MS,
  beginRun,
  busyUntil,
  endRun,
  handleRunToolHook,
  isBusy,
  isOwn,
  linkRunSession,
  resetRunLedgerForTests,
  withRunInterval
} from '../../src/main/automations/run-ledger'

const WWW = '/org/proj/www'
const T0 = Date.parse('2026-12-18T10:00:00Z')
const RUN = 'run-sid-1'

/** The files on a fake disk: path to mtime. */
let disk: Map<string, number>

beforeEach(() => {
  disk = new Map()
  resetRunLedgerForTests({
    stat: async (file) => (disk.has(file) ? { mtimeMs: disk.get(file)! } : null),
    realpath: async (file) => file
  })
})

const write = (file: string, mtimeMs: number) => ({ kind: 'write' as const, file, mtimeMs })

function postTool(sid: string, tool: string, input: Record<string, unknown>, id = 'tu-1') {
  return { session_id: sid, tool_name: tool, tool_input: input, tool_use_id: id }
}

describe('records file tool writes (AC-1)', () => {
  it('a file tool write from a run session names its automation, project, path and mtime', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    disk.set(`${WWW}/notes.md`, T0 + 500)
    await handleRunToolHook('PostToolUse', postTool(RUN, 'Write', { file_path: `${WWW}/notes.md` }))

    expect(isOwn('a1', WWW, [write(`${WWW}/notes.md`, T0 + 500)], T0 + 600)).toBe(true)
    // Another mtime is another write: not the run's.
    expect(isOwn('a1', WWW, [write(`${WWW}/notes.md`, T0 + 900)], T0 + 1_000)).toBe(false)
    // Never another automation's, nor another project's.
    expect(isOwn('a2', WWW, [write(`${WWW}/notes.md`, T0 + 500)], T0 + 600)).toBe(false)
    expect(isOwn('a1', '/org/other', [write(`${WWW}/notes.md`, T0 + 500)], T0 + 600)).toBe(false)
  })

  it('reads a relative path against the project, and a notebook path', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    disk.set(`${WWW}/src/a.ts`, T0 + 1)
    disk.set(`${WWW}/nb.ipynb`, T0 + 2)
    await handleRunToolHook('PostToolUse', postTool(RUN, 'Edit', { file_path: 'src/a.ts' }))
    await handleRunToolHook(
      'PostToolUse',
      postTool(RUN, 'NotebookEdit', { notebook_path: `${WWW}/nb.ipynb` })
    )
    expect(isOwn('a1', WWW, [write(`${WWW}/src/a.ts`, T0 + 1)], T0 + 10)).toBe(true)
    expect(isOwn('a1', WWW, [write(`${WWW}/nb.ipynb`, T0 + 2)], T0 + 10)).toBe(true)
  })

  it('a subagent (same session id) and a session the run started count as the run', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    linkRunSession('child-sid', `run:${RUN}`)
    disk.set(`${WWW}/a.md`, T0 + 10)
    disk.set(`${WWW}/b.md`, T0 + 20)
    await handleRunToolHook('PostToolUse', {
      ...postTool(RUN, 'Write', { file_path: `${WWW}/a.md` }),
      agent_id: 'sub-1'
    })
    await handleRunToolHook(
      'PostToolUse',
      postTool('child-sid', 'Write', { file_path: `${WWW}/b.md` })
    )
    expect(
      isOwn('a1', WWW, [write(`${WWW}/a.md`, T0 + 10), write(`${WWW}/b.md`, T0 + 20)], T0 + 30)
    ).toBe(true)
  })

  it('ignores a session that is no run’s, and a tool that writes no file', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    disk.set(`${WWW}/a.md`, T0 + 10)
    await handleRunToolHook(
      'PostToolUse',
      postTool('operator-sid', 'Write', { file_path: `${WWW}/a.md` })
    )
    await handleRunToolHook('PostToolUse', postTool(RUN, 'Read', { file_path: `${WWW}/a.md` }))
    expect(isOwn('a1', WWW, [write(`${WWW}/a.md`, T0 + 10)], T0 + 30)).toBe(false)
  })

  it('an event is the run’s only when every probe is', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    disk.set(`${WWW}/a.md`, T0 + 10)
    await handleRunToolHook('PostToolUse', postTool(RUN, 'Write', { file_path: `${WWW}/a.md` }))
    expect(
      isOwn('a1', WWW, [write(`${WWW}/a.md`, T0 + 10), write(`${WWW}/b.md`, T0 + 12)], T0 + 30)
    ).toBe(false)
    expect(isOwn('a1', WWW, [], T0 + 30)).toBe(false)
  })
})

describe('records shell intervals (AC-2)', () => {
  it('a file whose mtime falls inside a Bash call, widened by the slack, is the run’s', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    await handleRunToolHook(
      'PreToolUse',
      postTool(RUN, 'Bash', { command: 'npm run fmt' }, 'b1'),
      T0 + 1_000
    )
    await handleRunToolHook('PostToolUse', postTool(RUN, 'Bash', {}, 'b1'), T0 + 5_000)

    expect(isOwn('a1', WWW, [write(`${WWW}/x.ts`, T0 + 3_000)], T0 + 6_000)).toBe(true)
    expect(isOwn('a1', WWW, [write(`${WWW}/x.ts`, T0 + 5_000 + SHELL_SLACK_MS)], T0 + 7_000)).toBe(
      true
    )
    expect(
      isOwn('a1', WWW, [write(`${WWW}/x.ts`, T0 + 5_000 + SHELL_SLACK_MS + 1)], T0 + 7_000)
    ).toBe(false)
    expect(
      isOwn('a1', WWW, [write(`${WWW}/x.ts`, T0 + 1_000 - SHELL_SLACK_MS - 1)], T0 + 7_000)
    ).toBe(false)
  })

  it('a failed Bash call closes its interval too', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    await handleRunToolHook('PreToolUse', postTool(RUN, 'Bash', {}, 'b1'), T0 + 1_000)
    await handleRunToolHook('PostToolUseFailure', postTool(RUN, 'Bash', {}, 'b1'), T0 + 2_000)
    expect(isOwn('a1', WWW, [write(`${WWW}/x.ts`, T0 + 9_000)], T0 + 10_000)).toBe(false)
  })

  it('a call that never closes stays open until the run ends, then closes there', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    await handleRunToolHook('PreToolUse', postTool(RUN, 'Bash', {}, 'b1'), T0 + 1_000)
    expect(isOwn('a1', WWW, [write(`${WWW}/x.ts`, T0 + 60_000)], T0 + 61_000)).toBe(true)
    endRun(RUN, T0 + 70_000)
    expect(isOwn('a1', WWW, [write(`${WWW}/x.ts`, T0 + 69_000)], T0 + 75_000)).toBe(true)
    expect(isOwn('a1', WWW, [write(`${WWW}/x.ts`, T0 + 80_000)], T0 + 85_000)).toBe(false)
  })
})

describe('records verb writes (AC-3)', () => {
  it('a verb called on the run credential writes inside an interval of that run', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    const card = '/org/proj/www/.harnu/memory/roadmap/T1-x.md'
    let mtime = 0
    await withRunInterval(`run:${RUN}`, async () => {
      mtime = Date.now()
    })
    expect(isOwn('a1', WWW, [write(card, mtime)], Date.now())).toBe(true)
  })

  it('a verb with no run credential runs as it is and records nothing', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    const answer = await withRunInterval(undefined, async () => 42)
    expect(answer).toBe(42)
    expect(isOwn('a1', WWW, [write('/x', Date.now())], Date.now())).toBe(false)
  })

  it('a step closed by a settle of a run session is the run’s; one by anyone else is not', () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    linkRunSession('verifier-sid', RUN)
    expect(isOwn('a1', WWW, [{ kind: 'settle', by: 'verifier-sid' }], T0 + 10)).toBe(true)
    expect(isOwn('a1', WWW, [{ kind: 'settle', by: RUN }], T0 + 10)).toBe(true)
    expect(isOwn('a1', WWW, [{ kind: 'settle', by: 'someone-else' }], T0 + 10)).toBe(false)
    expect(isOwn('a2', WWW, [{ kind: 'settle', by: RUN }], T0 + 10)).toBe(false)
  })
})

describe('busy and the tail', () => {
  it('is busy while the run is live and for the tail after it ends', () => {
    expect(isBusy('a1', WWW, T0)).toBe(false)
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    expect(isBusy('a1', WWW, T0 + 1)).toBe(true)
    expect(isBusy('a2', WWW, T0 + 1)).toBe(false)
    endRun(RUN, T0 + 10_000)
    expect(isBusy('a1', WWW, T0 + 10_000 + OWN_RUN_TAIL_MS - 1)).toBe(true)
    expect(isBusy('a1', WWW, T0 + 10_000 + OWN_RUN_TAIL_MS)).toBe(false)
    expect(busyUntil('a1', WWW)).toBe(T0 + 10_000 + OWN_RUN_TAIL_MS)
  })

  it('forgets a finished run once it has been quiet for the retention window', async () => {
    beginRun(RUN, { automationId: 'a1', folder: WWW }, T0)
    disk.set(`${WWW}/a.md`, T0 + 10)
    await handleRunToolHook(
      'PostToolUse',
      postTool(RUN, 'Write', { file_path: `${WWW}/a.md` }),
      T0 + 10
    )
    endRun(RUN, T0 + 1_000)
    expect(
      isOwn('a1', WWW, [write(`${WWW}/a.md`, T0 + 10)], T0 + 1_000 + RETAIN_AFTER_END_MS)
    ).toBe(true)
    expect(
      isOwn('a1', WWW, [write(`${WWW}/a.md`, T0 + 10)], T0 + 1_000 + RETAIN_AFTER_END_MS + 1)
    ).toBe(false)
  })
})
