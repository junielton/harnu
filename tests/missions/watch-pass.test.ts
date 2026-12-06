/**
 * Automations P2 S-2 — the mission observer runs the watch rules and says each finding once (spec
 * `docs/specs/2026-12-04-automations-p2-missions`, "Where the inputs come from" and "Where a finding
 * goes").
 *
 * Every pass here is the real `observeOpenMissions` over a real temporary repo. Its outside sources are
 * plain fakes: the pull request join (`v4Facts`), the fleet rows of the linked sessions, the worktree
 * probe and the Activity notifier. Every process the pass could start is recorded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({
  userDataDir: '',
  /** Every command a child process was asked to run, as `file args…`. */
  processes: [] as string[]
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

// The fleet scan reads the real ~/.claude/projects: keep the tests off it.
vi.mock('../../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/claude-reader')>()),
  scanFolders: async (): Promise<unknown[]> => []
}))

// Every process the pass could start, recorded: no `claude` may be among them.
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const note =
    <F extends (...a: never[]) => unknown>(fn: F) =>
    (...a: Parameters<F>): ReturnType<F> => {
      const [file, args] = a as unknown as [string, unknown]
      h.processes.push([file, ...(Array.isArray(args) ? args : [])].join(' '))
      return fn(...a) as ReturnType<F>
    }
  return {
    ...real,
    spawn: note(real.spawn),
    spawnSync: note(real.spawnSync),
    exec: note(real.exec),
    execSync: note(real.execSync),
    execFile: note(real.execFile),
    execFileSync: note(real.execFileSync),
    fork: note(real.fork)
  }
})

import {
  buildMissionRecordContent,
  type MissionV4,
  type StepV4
} from '../../src/main/missions/model'
import type { FactsDeps } from '../../src/main/missions/facts'
import type { MissionChildState } from '../../src/main/mcp/fleet-snapshot'
import type { WorktreeProbe } from '../../src/main/missions/watch'
import type { YourMoveCard, YourMoveState } from '../../src/main/your-move/core'
import { realTmpdir } from '../helpers/tmp'

const MIN = 60 * 1000
const NOW = Date.parse('2026-12-06T12:00:00.000Z')
const ago = (ms: number): string => new Date(NOW - ms).toISOString()

const ID = 'mnt-0a1b2c3d'
const LEADER = '11111111-1111-4111-8111-111111111111'
const WORKER = '22222222-2222-4222-8222-222222222222'
const HELPER = '33333333-3333-4333-8333-333333333333'

let root = ''
let ud = ''
let wt = ''
let ipc: typeof import('../../src/main/mission-ipc')

const v4Dir = (): string => path.join(root, '.harnu', 'missions-v4')
const ledgerFile = (): string => path.join(root, '.harnu', 'missions', `${ID}.ledger.jsonl`)

function step(over: Partial<StepV4> = {}): StepV4 {
  return {
    id: 'stp-1',
    title: 'Ship the importer',
    acs: [{ id: 'ac-1', text: 'A second session checked the importer', by: 'session' }],
    links: [{ kind: 'session', ref: WORKER }],
    blockers: [],
    startedAt: ago(120 * MIN),
    ...over
  }
}

function record(over: Partial<MissionV4> = {}): MissionV4 {
  return {
    schemaVersion: 4,
    id: ID,
    title: 'Notes search',
    doneWhen: 'Search finds every note',
    status: 'open',
    milestones: [],
    steps: [step()],
    sessions: [{ id: LEADER, role: 'leads', from: ago(600 * MIN), to: null }],
    links: [],
    blockers: [],
    ...over
  } as MissionV4
}

function seed(rec: MissionV4): void {
  mkdirSync(v4Dir(), { recursive: true })
  writeFileSync(
    path.join(v4Dir(), `${rec.id}-notes-search.md`),
    buildMissionRecordContent(rec, '# Log\n')
  )
}

/** No pull request anywhere; every path exists. */
const noPrs = (): FactsDeps => ({
  findPrs: async () => ({ ghAvailable: true, worktrees: {}, branches: {}, numbers: {} }),
  findMainCi: async () => ({ ghAvailable: true, byNumber: {} }),
  lastKnown: () => null,
  pathExists: async () => true,
  taskState: () => undefined
})

/** A known, idle session whose transcript last moved `quietMs` ago. */
function quiet(sessionId: string, quietMs: number): MissionChildState {
  return {
    sessionId,
    known: true,
    status: 'idle',
    taskState: 'idle',
    modified: ago(quietMs),
    pendingApprovals: 0
  }
}

interface Watch {
  notices: Array<Record<string, unknown>>
  sessionsAsked: string[][]
  probed: string[]
  deps: {
    sessions: (ids: readonly string[]) => Promise<readonly MissionChildState[]>
    probe: (ref: string, now: number) => Promise<WorktreeProbe | null>
    notify: (notice: Record<string, unknown>) => unknown
  }
}

function watch(
  rows: readonly MissionChildState[],
  probes: Readonly<Record<string, WorktreeProbe>> = {}
): Watch {
  const w: Watch = {
    notices: [],
    sessionsAsked: [],
    probed: [],
    deps: {
      sessions: async (ids) => {
        w.sessionsAsked.push([...ids])
        return rows.filter((r) => ids.includes(r.sessionId))
      },
      probe: async (ref) => {
        w.probed.push(ref)
        return probes[ref] ?? null
      },
      notify: (notice) => {
        w.notices.push(notice)
      }
    }
  }
  return w
}

async function pass(w: Watch, now: number): Promise<void> {
  await ipc.observeOpenMissions([root], now, { v4Facts: noPrs, watch: w.deps })
  const store = await import('../../src/main/missions/ledger-store')
  await store.flushLedgerStore()
}

/** The `watch` rows the repo's ledger file holds. */
function watchRows(): Array<{ kind: string; ref: string; stepId?: string }> {
  if (!existsSync(ledgerFile())) return []
  return readFileSync(ledgerFile(), 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as { kind: string; ref: string; stepId?: string })
    .filter((r) => r.kind === 'watch')
}

beforeEach(async () => {
  ud = mkdtempSync(path.join(realTmpdir(), 'harnu-watch-ud-'))
  h.userDataDir = ud
  h.processes = []
  root = mkdtempSync(path.join(realTmpdir(), 'harnu-watch-'))
  wt = path.join(root, '.claude', 'worktrees', 'importer')
  vi.resetModules()
  ipc = await import('../../src/main/mission-ipc')
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(ud, { recursive: true, force: true })
})

describe('one notice', () => {
  it('a step quiet for 61 minutes raises exactly one notice over 10 passes and across a restart, with no claude process started', async () => {
    seed(record())
    const w = watch([quiet(WORKER, 61 * MIN)])

    for (let i = 0; i < 10; i++) await pass(w, NOW + i * 1000)

    expect(w.notices).toHaveLength(1)
    expect(w.notices[0]).toMatchObject({
      folderPath: root,
      kind: 'warning',
      // Deep-linked to the mission's leader.
      sessionId: LEADER
    })
    expect(String(w.notices[0].title)).toContain('Ship the importer')
    // One ledger row, keyed by the finding's key: what makes "said once" survive a restart.
    expect(watchRows()).toEqual([
      expect.objectContaining({
        kind: 'watch',
        stepId: 'stp-1',
        ref: `${ID}/stp-1:stalled@${ago(61 * MIN)}`
      })
    ])
    // The pass holds the finding for the next slice to read.
    expect(ipc.watchFindingsOf(ID)).toEqual([
      expect.objectContaining({ kind: 'stalled', stepId: 'stp-1' })
    ])

    // A restart: every module starts over, memory empty. The ledger row is what remembers.
    vi.resetModules()
    ipc = await import('../../src/main/mission-ipc')
    const after = watch([quiet(WORKER, 61 * MIN)])
    for (let i = 0; i < 10; i++) await pass(after, NOW + 10 * 1000 + i * 1000)
    expect(after.notices).toEqual([])
    expect(watchRows()).toHaveLength(1)
    expect(ipc.watchFindingsOf(ID)).toHaveLength(1)

    // No `claude` was started, by either process lifetime.
    expect(h.processes.filter((p) => /claude/i.test(p))).toEqual([])
  })

  it('a step quiet for 59 minutes raises nothing and records nothing', async () => {
    seed(record())
    const w = watch([quiet(WORKER, 59 * MIN)])
    await pass(w, NOW)
    expect(w.notices).toEqual([])
    expect(watchRows()).toEqual([])
    expect(ipc.watchFindingsOf(ID)).toEqual([])
  })

  it('new activity makes a new key, and the stall after it is said once more', async () => {
    seed(record())
    await pass(watch([quiet(WORKER, 61 * MIN)]), NOW)
    // The worker moved 29 minutes in: quiet again, but not for long enough yet.
    const moved = { ...quiet(WORKER, 0), modified: new Date(NOW + 29 * MIN).toISOString() }
    const soon = watch([moved])
    await pass(soon, NOW + 30 * MIN)
    expect(soon.notices).toEqual([])
    expect(ipc.watchFindingsOf(ID)).toEqual([])
    // 61 minutes after that activity: a new, later stall, said once more.
    const later = watch([moved])
    await pass(later, NOW + 29 * MIN + 61 * MIN)
    expect(later.notices).toHaveLength(1)
    expect(watchRows()).toHaveLength(2)
  })

  it('several new keys in one pass and one folder make one notice that leads with the count', async () => {
    seed(
      record({
        steps: [
          step(),
          step({
            id: 'stp-2',
            title: 'Ship the exporter',
            links: [{ kind: 'session', ref: HELPER }]
          })
        ]
      })
    )
    const w = watch([quiet(WORKER, 61 * MIN), quiet(HELPER, 90 * MIN)])
    await pass(w, NOW)
    expect(w.notices).toHaveLength(1)
    expect(String(w.notices[0].title)).toMatch(/^2 /)
    expect(String(w.notices[0].description)).toContain('Ship the importer')
    expect(String(w.notices[0].description)).toContain('Ship the exporter')
    expect(watchRows()).toHaveLength(2)
  })

  it('a parked step (pushed work, no pull request) is said once, keyed by its head', async () => {
    seed(record({ steps: [step({ links: [{ kind: 'worktree', ref: wt }] })] }))
    const head = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
    const w = watch([quiet(LEADER, 5 * MIN)], {
      [wt]: { ref: wt, head, commitsPastBase: 2, clean: true }
    })
    await pass(w, NOW)
    await pass(w, NOW + MIN)
    expect(w.notices).toHaveLength(1)
    expect(w.probed).toContain(wt)
    expect(watchRows()).toEqual([expect.objectContaining({ ref: `${ID}/stp-1:no-pr@${head}` })])
  })

  it('never writes the mission record', async () => {
    seed(record())
    const file = path.join(v4Dir(), `${ID}-notes-search.md`)
    const before = readFileSync(file, 'utf8')
    await pass(watch([quiet(WORKER, 61 * MIN)]), NOW)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
})

describe('closed mission', () => {
  it('after a mission closes, the next pass reads no session or worktree for it, its findings are gone, and its Your move card closes as source-resolved', async () => {
    const head = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
    const steps = [
      step(),
      step({
        id: 'stp-2',
        title: 'Ship the exporter',
        startedAt: undefined,
        links: [{ kind: 'worktree', ref: wt }]
      })
    ]
    seed(record({ steps }))
    const probes = { [wt]: { ref: wt, head, commitsPastBase: 2, clean: true } }

    const open = watch([quiet(WORKER, 61 * MIN)], probes)
    await pass(open, NOW)
    expect(open.sessionsAsked.flat()).toContain(WORKER)
    expect(open.probed).toEqual([wt])
    expect(
      ipc
        .watchFindingsOf(ID)
        .map((f) => f.kind)
        .sort()
    ).toEqual(['parked', 'stalled'])

    // The card Your move filed for the mission while it was open.
    const { repoRoot } = await import('../../src/main/data-dir')
    const card: YourMoveCard = {
      id: 'ym-1',
      sessionId: LEADER,
      folder: root,
      kind: 'do',
      ask: 'Step "Ship the importer" stalled',
      source: 'mission',
      sourceKey: `mission:${ID}:stalled`,
      lane: 'live',
      mission: {
        missionId: ID,
        root: repoRoot(root),
        item: {} as NonNullable<YourMoveCard['mission']>['item']
      },
      openedAt: NOW,
      updatedAt: NOW
    }
    const state: YourMoveState = { version: 1, cards: [card], cursors: {} }

    // The mission closes.
    seed(record({ steps, status: 'closed' } as Partial<MissionV4>))

    const closed = watch([quiet(WORKER, 61 * MIN)], probes)
    await pass(closed, NOW + MIN)
    expect(closed.sessionsAsked).toEqual([])
    expect(closed.probed).toEqual([])
    expect(closed.notices).toEqual([])
    expect(ipc.watchFindingsOf(ID)).toEqual([])

    const ym = await import('../../src/main/your-move/source-mission')
    const views = await ym.readRecordViews([root], {
      readDetail: async () => null,
      leaderGone: async () => false,
      now: NOW + MIN
    })
    const next = ym.reconcileMissions(
      state,
      { unreadable: [] },
      [repoRoot(root)],
      'live',
      () => 'ym-2',
      NOW + MIN,
      views
    )
    expect(next.cards.find((c) => c.id === 'ym-1')).toMatchObject({
      closedBy: 'source-resolved'
    })
  })

  it('a session-end pass that does not cover the mission keeps its findings', async () => {
    seed(record())
    await pass(watch([quiet(WORKER, 61 * MIN)]), NOW)
    expect(ipc.watchFindingsOf(ID)).toHaveLength(1)
    const w = watch([quiet(WORKER, 61 * MIN)])
    await ipc.observeOpenMissions([root], NOW + MIN, {
      v4Facts: noPrs,
      watch: w.deps,
      onlySessions: new Set([HELPER])
    })
    expect(ipc.watchFindingsOf(ID)).toHaveLength(1)
  })
})
