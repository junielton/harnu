import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { AS_GIVEN, type WorktreeBundle } from '../src/main/gc/bundle-core'
import {
  applyPrBindings,
  shelveOnCloseNotice,
  type OpenSession,
  type PrBindingInput
} from '../src/main/gc/pr-binding-core'
import {
  shelveCandidate,
  shelveVerdict,
  type ShelveProbe
} from '../src/main/gc/shelve-eligibility-core'
import { runShelveCycle, type ShelveCycleDeps } from '../src/main/gc/shelve-cycle'
import { createCycleState } from '../src/main/gc/gc-cycle'
import { createJobQueue } from '../src/main/gc/gc-jobs-core'
import { defaultGcPrefs, type GcPrefs, type PrBinding } from '../src/main/gc/gc-prefs'
import type { ShelveDecision, ShelveOutcome } from '../src/main/gc/shelve-exec-shell'
import type { BranchFacts, PrFacts } from '../src/main/reaper/reaper-core'
import { partitionShelved } from '../src/renderer/src/lib/shelved-sidebar'
import { DAY, NOW, REPO, bundle, reapItem } from './gc-fixtures'

/**
 * Clean a worktree when its PR merges, S-4 (AC-14 to AC-17): a bound PR closed without merging
 * shelves its worktree at once instead of waiting out the idle threshold, and nothing else changes.
 */

const HEAD = 'a'.repeat(40)
const WT = '/ws/trees/PROJ-231-wave-1'
const BRANCH = 'feat/PROJ-231-wave-1'
const ID = `${REPO}::worktree::${WT}`
const CLOSED_AT = NOW - 3_600_000

const binding: PrBinding = {
  path: WT,
  branch: BRANCH,
  repoPath: REPO,
  prNumber: 61,
  sessionId: 'opener-1',
  at: NOW - DAY
}

const pr = (over: Partial<PrFacts> = {}): PrFacts => ({
  number: 61,
  state: 'CLOSED',
  reviewDecision: null,
  ci: 'passing',
  mergedAt: null,
  closedAt: new Date(CLOSED_AT).toISOString(),
  headRefOid: HEAD,
  baseRefName: 'main',
  mergeCommitOid: null,
  ...over
})

/** Closed unmerged, active ten minutes ago: far inside the 3-day shelving threshold. */
const recent = (over: Parameters<typeof bundle>[2] = {}): WorktreeBundle =>
  bundle(WT, 'review', {
    item: reapItem(WT, { branch: BRANCH, diskBytes: 1_000_000 }),
    fate: { fate: 'closed-unmerged', signal: null, strong: false },
    reason: { code: 'closed-unmerged', detail: 'closed' },
    lastSignOfLifeAt: NOW - 600_000,
    localTip: HEAD,
    ...over
  })

const idleOpener = (over: Partial<OpenSession> = {}): OpenSession => ({
  sessionId: 'opener-1',
  busy: false,
  openCard: false,
  lastActivityAt: CLOSED_AT - 60_000,
  ...over
})

function input(over: Partial<PrBindingInput> & { prFacts?: PrFacts } = {}): PrBindingInput {
  const { prFacts, ...rest } = over
  const facts = { pr: prFacts ?? pr() } as unknown as BranchFacts
  return {
    bundles: [recent()],
    bindings: { [WT]: binding },
    fateInputs: new Map([[ID, { facts, localTip: HEAD }]]),
    canonical: AS_GIVEN,
    scanStartedAt: () => NOW,
    now: NOW,
    persisting: true,
    switchOn: () => true,
    autopilotActive: false,
    shelvingActive: true,
    released: {},
    releasedFrom: {},
    openSessions: () => [],
    ...rest
  }
}

const prefs = (shelve: Partial<GcPrefs['shelve']> = {}): GcPrefs => {
  const p = defaultGcPrefs()
  return { ...p, shelve: { ...p.shelve, enabled: true, firstReportAcknowledged: true, ...shelve } }
}

const probe = (over: Partial<ShelveProbe> = {}): ShelveProbe => ({
  headSha: HEAD,
  workStamp: null,
  newestMtime: NOW - 60_000,
  lastCommitAt: NOW - 120_000,
  manifestDelegates: false,
  ...over
})

const ctx = (over: { drifted?: string[]; paused?: string[] } = {}) => ({
  prefs: prefs(),
  driftedCwds: over.drifted ?? [],
  shelvedIds: new Set<string>(),
  pausedStackIds: over.paused ?? [],
  now: NOW
})

function cycleRig(
  p: GcPrefs,
  probed: ShelveProbe = probe()
): {
  deps: ShelveCycleDeps
  decisions: ShelveDecision[]
  activity: Array<{ folderPath: string; title: string; description: string }>
} {
  const decisions: ShelveDecision[] = []
  const activity: Array<{ folderPath: string; title: string; description: string }> = []
  let n = 0
  const deps: ShelveCycleDeps = {
    prefs: () => p,
    driftedCwds: () => [],
    shelvedIds: async () => new Set(),
    pausedStackIds: () => [],
    probe: async () => probed,
    shelve: async (d): Promise<ShelveOutcome> => {
      decisions.push(d)
      return {
        ok: true,
        record: { tipRef: 'refs/archive/x/tip', wipRef: null, headSha: HEAD } as never,
        entry: {
          id: d.id,
          repoPath: d.repoPath,
          worktreePath: d.worktreePath,
          branch: d.branch,
          headSha: HEAD,
          namespace: 'refs/archive/x',
          shelvedAt: NOW,
          idleDays: d.idleDays,
          reason: 'Shelved',
          freedBytes: d.diskBytes
        } as never
      }
    },
    lock: async (_repo, work) => ({ ok: true, value: await work() }),
    queue: createJobQueue({
      newId: () => `job-${++n}`,
      emitProgress: () => undefined,
      emitDone: () => undefined
    }),
    journal: async () => undefined,
    disableShelving: async () => undefined,
    notify: () => undefined,
    activity: (x) => activity.push(x),
    now: () => NOW
  }
  return { deps, decisions, activity }
}

describe('shelve on an unmerged close (S-4)', () => {
  it('shelves at once', async () => {
    const out = applyPrBindings(input())
    const b = out.bundles[0]!
    expect(b.earlyShelve).toEqual({ prNumber: 61, headRefOid: HEAD })
    // Without the binding, today's rule: too recent.
    expect(shelveVerdict(recent(), probe(), ctx())).toEqual({
      eligible: false,
      reason: 'too-recent'
    })
    // With it, however recently it was active.
    expect(shelveVerdict(b, probe(), ctx()).eligible).toBe(true)

    // The idle opener is archived first, judged against the close time.
    const withOpener = applyPrBindings(
      input({ bundles: [recent({ session: 'open-idle' })], openSessions: () => [idleOpener()] })
    )
    expect(withOpener.archives.map((a) => [a.sessionId, a.why])).toEqual([['opener-1', 'closed']])
    expect(withOpener.bundles[0]!.session).toBe('none')
    expect(withOpener.bundles[0]!.earlyShelve?.archivedSessionId).toBe('opener-1')
    expect(shelveVerdict(withOpener.bundles[0]!, probe(), ctx()).eligible).toBe(true)
    // Active after the close: spared, and shelving still refuses on the open session.
    const active = applyPrBindings(
      input({
        bundles: [recent({ session: 'open-idle' })],
        openSessions: () => [idleOpener({ lastActivityAt: CLOSED_AT + 1 })]
      })
    )
    expect(active.archives).toEqual([])
    expect(shelveVerdict(active.bundles[0]!, probe(), ctx())).toEqual({
      eligible: false,
      reason: 'session'
    })

    // The shelving cycle takes it on its next run.
    const r = cycleRig(prefs())
    const rec = await runShelveCycle(r.deps, [b], createCycleState())
    expect(rec.shelved.map((s) => s.id)).toEqual([ID])
  })

  it('refusals hold', () => {
    const flagged = applyPrBindings(input()).bundles[0]!
    // A commit after the close: HEAD is no longer the PR head, so the normal threshold applies.
    expect(shelveVerdict(flagged, probe({ headSha: 'c'.repeat(40) }), ctx())).toEqual({
      eligible: false,
      reason: 'too-recent'
    })
    expect(
      applyPrBindings(input({ prFacts: pr({ headRefOid: 'c'.repeat(40) }) })).bundles[0]!
        .earlyShelve
    ).toBeUndefined()
    // An open or a merged PR is not an unmerged close.
    expect(
      applyPrBindings(input({ prFacts: pr({ state: 'OPEN', closedAt: null }) })).bundles[0]!
        .earlyShelve
    ).toBeUndefined()
    expect(
      applyPrBindings(input({ prFacts: pr({ state: 'MERGED' }), autopilotActive: false }))
        .bundles[0]!.earlyShelve
    ).toBeUndefined()

    // Every other shelving refusal still applies.
    const refused = (b: WorktreeBundle, p: ShelveProbe = probe(), c = ctx()): string | null => {
      const v = shelveVerdict({ ...b, earlyShelve: flagged.earlyShelve }, p, c)
      return v.eligible ? null : v.reason
    }
    expect(refused(recent({ keep: true }))).toBe('protected')
    expect(refused(recent({ stackIds: ['stack-1'] }))).toBe('stack')
    expect(refused(recent({ operation: 'rebase' }))).toBe('operation')
    expect(refused(recent({ nestedWorktrees: [`${WT}/inner`] }))).toBe('nested')
    expect(refused(recent(), probe(), ctx({ drifted: [`${WT}/api`] }))).toBe('drifted')
    expect(refused(recent(), probe({ manifestDelegates: true }))).toBe('delegated-manifest')
    // Another open session: never archived, so the shelve refuses on it.
    const other = applyPrBindings(
      input({
        bundles: [recent({ session: 'open-idle' })],
        openSessions: () => [idleOpener({ sessionId: 'someone-else' })]
      })
    )
    expect(other.archives).toEqual([])
    expect(refused(other.bundles[0]!)).toBe('session')
    // And the opener is not archived when something else would stop the shelve anyway.
    const kept = applyPrBindings(
      input({
        bundles: [recent({ session: 'open-idle', keep: true })],
        openSessions: () => [idleOpener()],
        shelveBlocked: (b) =>
          shelveCandidate(b, { prefs: prefs(), driftedCwds: [], shelvedIds: new Set() }) !== null
      })
    )
    expect(kept.archives).toEqual([])
  })

  it('switch and notice', async () => {
    // The per-repo switch off, or shelving off / report-only / paused (`shelvingActive`): no flag.
    expect(
      applyPrBindings(input({ switchOn: () => false })).bundles[0]!.earlyShelve
    ).toBeUndefined()
    expect(
      applyPrBindings(input({ shelvingActive: false })).bundles[0]!.earlyShelve
    ).toBeUndefined()
    const flagged = applyPrBindings(input()).bundles[0]!

    // Shelving still in its report-only first cycle: nothing is shelved even with a flag.
    const report = cycleRig(prefs({ firstReportAcknowledged: false }))
    await runShelveCycle(report.deps, [flagged], createCycleState())
    expect(report.decisions).toEqual([])
    expect(report.activity).toEqual([])
    // Shelving off.
    const off = cycleRig(prefs({ enabled: false }))
    await runShelveCycle(off.deps, [flagged], createCycleState())
    expect(off.decisions).toEqual([])

    // One Activity notice per early shelve, naming the PR, the branch and the archived opener.
    const r = cycleRig(prefs())
    await runShelveCycle(
      r.deps,
      [{ ...flagged, earlyShelve: { ...flagged.earlyShelve!, archivedSessionId: 'opener-1' } }],
      createCycleState()
    )
    expect(r.activity).toHaveLength(1)
    expect(r.activity[0]!.title).toBe(`PR #61 closed without merging: shelved \`${BRANCH}\`.`)
    expect(r.activity[0]!.description).toContain('opener-1')
    expect(shelveOnCloseNotice({ prNumber: 61, branch: BRANCH }).description).not.toContain(
      'opener'
    )
    // An ordinary idle shelve posts no such line.
    const plain = cycleRig(prefs(), probe({ newestMtime: null, lastCommitAt: NOW - 9 * DAY }))
    await runShelveCycle(
      plain.deps,
      [recent({ lastSignOfLifeAt: NOW - 9 * DAY })],
      createCycleState()
    )
    expect(plain.decisions).toHaveLength(1)
    expect(plain.activity).toEqual([])
  })

  it('stays in shelved section', () => {
    // The shelve path never detaches anything from the sidebar.
    for (const f of [
      'src/main/gc/shelve-cycle.ts',
      'src/main/gc/shelve-exec-shell.ts',
      'src/main/gc/pr-binding-core.ts'
    ]) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/detachFromSidebar|removeGhostFolder/)
    }
    // Only the opener is archived: one archive, for the session that opened the PR.
    const out = applyPrBindings(
      input({ bundles: [recent({ session: 'open-idle' })], openSessions: () => [idleOpener()] })
    )
    expect(out.archives.map((a) => a.sessionId)).toEqual(['opener-1'])

    // The sidebar lists the shelved worktree under its repo group, with its sessions kept.
    const REPO_ID = `${REPO}/.git`
    const session = (id: string) => ({ sessionId: id })
    const { live, byRepo } = partitionShelved(
      [
        { path: REPO, repoId: REPO_ID, isMainWorktree: true, sessions: [session('m')] },
        { path: WT, repoId: REPO_ID, sessions: [session('opener-1'), session('other')] }
      ],
      [{ id: ID, repoPath: REPO, worktreePath: WT, branch: BRANCH, shelvedAt: NOW }],
      NOW
    )
    expect(live.map((f) => f.path)).toEqual([REPO])
    expect(byRepo.get(REPO_ID)?.[0]?.branch).toBe(BRANCH)
    expect(byRepo.get(REPO_ID)?.[0]?.sessions.map((s) => s.sessionId)).toEqual([
      'opener-1',
      'other'
    ])
  })
})
