import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/mcp/memory-store', () => ({ resolveMemoryLocation: vi.fn() }))
vi.mock('../src/main/roadmap-ipc', () => ({ moveCardToReview: vi.fn(), resolveRoadmap: vi.fn() }))
vi.mock('../src/main/roadmap-watcher', () => ({ scanRoadmapDir: vi.fn() }))
vi.mock('../src/main/pr-stack', () => ({ findPrsForWorktrees: vi.fn() }))
vi.mock('../src/main/github-budget-tracker', () => ({
  githubReadsPaused: () => false,
  throttleState: () => 'normal'
}))
vi.mock('../src/main/pty', () => ({ resolveSessionAlias: (k: string): string => k }))

import {
  handlePrCreateHook,
  parseWorktreeOf,
  type PrWatchDeps,
  type WorktreeOfCwd
} from '../src/main/roadmap-pr-watch'
import type { WatchCard } from '../src/main/roadmap-pr-watch-core'
import {
  defaultGcPrefs,
  mergeIncomingPrefs,
  normalizeGcPrefs,
  withPrBinding,
  withoutPrBindings,
  type PrBinding
} from '../src/main/gc/gc-prefs'
import { applyPrBindings, staleBindings } from '../src/main/gc/pr-binding-core'
import { AS_GIVEN } from '../src/main/gc/bundle-core'
import { MAIN, NOW, WT_READY, bundle } from './gc-snapshot-fixtures'

/**
 * Clean a worktree when its PR merges, S-1 (AC-1 to AC-3): the `gh pr create` hook records which
 * PR a worktree opened, card or no card, and the card move to Review keeps its behavior.
 */

const WT = `${MAIN}/.claude/worktrees/PROJ-231-wave-1`
const AT = Date.parse('2026-12-11T10:00:00Z')

function inProgress(slug: string, over: Partial<WatchCard> = {}): WatchCard {
  return {
    slug,
    status: 'in-progress',
    substrate: 'worktree',
    executedIn: `card/${slug}`,
    session: 'real-1',
    ...over
  } as WatchCard
}

function makeDeps(over: Partial<PrWatchDeps> & { cards?: WatchCard[] } = {}): {
  deps: PrWatchDeps
  bindings: PrBinding[]
  moves: string[]
} {
  const bindings: PrBinding[] = []
  const moves: string[] = []
  const cards = over.cards ?? []
  const deps: PrWatchDeps = {
    listFolders: async () => [],
    locate: async () => ({ roadmapDir: '/r', repoKey: 'repo', checkout: MAIN }),
    scanCards: async () => cards,
    enabled: async () => true,
    findPrs: async () => ({ ghAvailable: true, branches: {} }),
    move: async (_f, slug) => {
      moves.push(slug)
      return { ok: true, moved: true }
    },
    originRemote: async () => 'git@github.com:acme/web.git',
    resolveAlias: (k) => k,
    notify: () => undefined,
    worktreeOf: async (): Promise<WorktreeOfCwd | null> => ({
      path: WT,
      branch: 'feat/PROJ-231-wave-1',
      repoPath: MAIN
    }),
    recordBinding: async (b) => {
      bindings.push(b)
    },
    now: () => AT,
    ...over
  }
  return { deps, bindings, moves }
}

const body = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  session_id: 'real-1',
  cwd: `${WT}/api`,
  tool_input: { command: 'gh pr create --fill' },
  tool_response: { stdout: 'https://github.com/acme/web/pull/48\n', stderr: '' },
  ...over
})

const expected: PrBinding = {
  path: WT,
  branch: 'feat/PROJ-231-wave-1',
  repoPath: MAIN,
  prNumber: 48,
  sessionId: 'real-1',
  at: AT
}

describe('pr-binding (S-1)', () => {
  it('records with and without card', async () => {
    // A card bound to the session: the binding is written AND the card moves, as before.
    const withCard = makeDeps({ cards: [inProgress('t5')] })
    expect(await handlePrCreateHook(body(), withCard.deps)).toBe(true)
    expect(withCard.bindings).toEqual([expected])
    expect(withCard.moves).toEqual(['t5'])

    // No card at all: the binding is still written; nothing moves.
    const noCard = makeDeps()
    expect(await handlePrCreateHook(body(), noCard.deps)).toBe(false)
    expect(noCard.bindings).toEqual([expected])
    expect(noCard.moves).toEqual([])

    // The Review switch off governs the card move only, never the record.
    const switchOff = makeDeps({ cards: [inProgress('t5')], enabled: async () => false })
    await handlePrCreateHook(body(), switchOff.deps)
    expect(switchOff.bindings).toEqual([expected])
    expect(switchOff.moves).toEqual([])

    // The worktree is read from git: root, branch and main checkout of a linked worktree.
    expect(
      parseWorktreeOf(
        [WT, `${MAIN}/.git/worktrees/PROJ-231-wave-1`, `${MAIN}/.git`, 'feat/PROJ-231-wave-1'].join(
          '\n'
        )
      )
    ).toEqual({ path: WT, branch: 'feat/PROJ-231-wave-1', repoPath: MAIN })

    // And it survives the prefs file: normalized on read, kept by a settings write.
    const prefs = withPrBinding(defaultGcPrefs(), expected)
    const reread = normalizeGcPrefs(JSON.parse(JSON.stringify(prefs)))
    expect(reread.prBindings).toEqual({ [WT]: expected })
    expect(mergeIncomingPrefs(reread, { graceDays: 5, prBindings: {} }).prBindings).toEqual({
      [WT]: expected
    })
  })

  it('ignores foreign and main', async () => {
    // A PR URL of another repo.
    const foreign = makeDeps()
    await handlePrCreateHook(
      body({ tool_response: 'https://github.com/acme/api-gateway/pull/7' }),
      foreign.deps
    )
    expect(foreign.bindings).toEqual([])

    // A command that printed no PR URL, and a command that is not `gh pr create`.
    const silent = makeDeps()
    await handlePrCreateHook(body({ tool_response: { stdout: '', stderr: 'failed' } }), silent.deps)
    await handlePrCreateHook(body({ tool_input: { command: 'gh pr view 48' } }), silent.deps)
    expect(silent.bindings).toEqual([])

    // A main checkout: git says its git dir IS the common dir, so there is no worktree.
    expect(parseWorktreeOf([MAIN, `${MAIN}/.git`, `${MAIN}/.git`, 'main'].join('\n'))).toBeNull()
    // A detached HEAD has no branch to bind.
    expect(
      parseWorktreeOf([WT, `${MAIN}/.git/worktrees/x`, `${MAIN}/.git`, 'HEAD'].join('\n'))
    ).toBeNull()
    const main = makeDeps({ cwd: MAIN, worktreeOf: async () => null } as Partial<PrWatchDeps>)
    await handlePrCreateHook(body({ cwd: MAIN }), main.deps)
    expect(main.bindings).toEqual([])

    // A binding that cannot be written never stops the card move.
    const failing = makeDeps({
      cards: [inProgress('t5')],
      recordBinding: async () => {
        throw new Error('disk full')
      }
    })
    expect(await handlePrCreateHook(body(), failing.deps)).toBe(true)
    expect(failing.moves).toEqual(['t5'])

    // A malformed optional field costs the field, not the binding.
    const stored = (over: object): Record<string, PrBinding> =>
      normalizeGcPrefs({ prBindings: { [WT]: { ...expected, ...over } } }).prBindings
    expect(stored({ restoredAt: AT })).toEqual({ [WT]: { ...expected, restoredAt: AT } })
    expect(stored({ openerArchivedAt: AT })).toEqual({
      [WT]: { ...expected, openerArchivedAt: AT }
    })
    expect(stored({ restoredAt: 'x', openerArchivedAt: -1 })).toEqual({ [WT]: expected })

    // Malformed stored bindings are dropped on read.
    const junk = normalizeGcPrefs({
      prBindings: {
        [WT]: { ...expected, prNumber: 'x' },
        '/elsewhere': { ...expected },
        [`${WT}-2`]: { ...expected, path: `${WT}-2`, sessionId: '' }
      }
    })
    expect(junk.prBindings).toEqual({})
  })

  it('replaces, drops and keeps card move', async () => {
    // A second PR from the same worktree replaces the binding.
    const first = withPrBinding(defaultGcPrefs(), expected)
    const second = withPrBinding(first, { ...expected, prNumber: 52, at: AT + 1 })
    expect(Object.keys(second.prBindings)).toEqual([WT])
    expect(second.prBindings[WT]!.prNumber).toBe(52)

    const other: PrBinding = {
      ...expected,
      path: `${MAIN}/.claude/worktrees/PROJ-347-wave-3`,
      branch: 'feat/PROJ-347-wave-3'
    }
    const bindings = { [WT]: expected, [other.path]: other }

    // A folder gone after a scan of its repo (it was cleaned): dropped. Not scanned: kept.
    expect(
      staleBindings(bindings, [], {
        scannedRepos: new Set([MAIN]),
        missingPaths: new Set([WT]),
        shelvedPaths: new Set(),
        prState: () => null
      })
    ).toEqual([expected])
    expect(
      staleBindings(bindings, [], {
        scannedRepos: new Set(),
        missingPaths: new Set([WT]),
        shelvedPaths: new Set(),
        prState: () => null
      })
    ).toEqual([])

    // The bundle at the folder now holds another branch, by a scan newer than the binding: dropped.
    const movedBinding = { ...expected, path: WT_READY }
    const judge = (scanStartedAt: () => number | null) =>
      applyPrBindings({
        bundles: [bundle(WT_READY, { item: { branch: 'feat/something-else' } })],
        bindings: { [WT_READY]: movedBinding },
        fateInputs: new Map(),
        canonical: AS_GIVEN,
        scanStartedAt,
        now: NOW,
        persisting: true,
        switchOn: () => true,
        autopilotActive: true,
        shelvingActive: true,
        released: {},
        releasedFrom: {},
        openSessions: () => []
      })
    const moved = judge(() => AT + 1)
    expect(moved.outdated).toEqual([movedBinding])
    expect(moved.bundles[0]!.pr).toBeUndefined()
    expect(
      staleBindings({ [WT_READY]: movedBinding }, moved.outdated, {
        scannedRepos: new Set(),
        missingPaths: new Set(),
        shelvedPaths: new Set(),
        prState: () => null
      })
    ).toEqual([movedBinding])
    // A scan no newer than the binding, or of unknown age, cannot tell: kept.
    expect(judge(() => AT).outdated).toEqual([])
    expect(judge(() => null).outdated).toEqual([])
    // Only the binding that was judged goes: one that replaced it meanwhile stays.
    expect(withoutPrBindings(second, [expected]).prBindings).toEqual(second.prBindings)
    expect(withoutPrBindings(second, [second.prBindings[WT]!]).prBindings).toEqual({})

    // The card move to Review behaves as before: a card that is not In Progress does not move.
    const notInProgress = makeDeps({ cards: [inProgress('t5', { status: 'review' })] })
    expect(await handlePrCreateHook(body(), notInProgress.deps)).toBe(false)
    expect(notInProgress.moves).toEqual([])
    expect(notInProgress.bindings).toHaveLength(1)
  })

  it('keeps the binding of a detached worktree, and of one on its branch but hidden', () => {
    const bound = { ...expected, path: WT_READY }
    const judge = (item: Record<string, unknown>) => {
      const b = bundle(WT_READY, { item })
      const out = applyPrBindings({
        bundles: [b],
        bindings: { [WT_READY]: bound },
        fateInputs: new Map(),
        canonical: AS_GIVEN,
        scanStartedAt: () => AT + 1,
        now: NOW,
        persisting: true,
        switchOn: () => true,
        autopilotActive: true,
        shelvingActive: true,
        released: {},
        releasedFrom: {},
        openSessions: () => []
      })
      return { b, out }
    }
    // A worktree in the middle of a rebase (or a bisect) has no branch, whatever a newer scan says.
    const detached = judge({ kind: 'detached-worktree', branch: undefined })
    expect(detached.out).toEqual({
      bundles: [detached.b],
      releases: [],
      archives: [],
      notices: [],
      outdated: []
    })
    expect(detached.out.bundles[0]).toBe(detached.b)
    const hidden = judge({ kind: 'hidden-folder', branch: expected.branch })
    expect(hidden.out.outdated).toEqual([])
    expect(hidden.out.bundles[0]).toBe(hidden.b)
    // Another named branch still drops it.
    expect(judge({ branch: 'feat/something-else' }).out.outdated).toEqual([bound])
  })
})
