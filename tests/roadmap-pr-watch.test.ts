import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: (): string => '/tmp', isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/pty', () => ({ resolveSessionAlias: (k: string): string => k }))

import {
  getReviewOnPrOpenFor,
  handlePrCreateHook,
  runPrWatchPass,
  setReviewOnPrOpenFor,
  type PrWatchDeps,
  type ReviewSwitchDeps
} from '../src/main/roadmap-pr-watch'
import type { WatchCard, WatchPr } from '../src/main/roadmap-pr-watch-core'

/**
 * T5 S-2 / S-3 — the two sources over stubbed IO: which card moves, when `gh`
 * is asked at all, and the guards (switch, repo, session).
 */
function makeDeps(over: Partial<PrWatchDeps> & { cards?: WatchCard[]; prs?: WatchPr[] } = {}): {
  deps: PrWatchDeps
  moves: Array<{ slug: string; evidence: string[] }>
  findCalls: string[][]
  notices: string[]
} {
  const moves: Array<{ slug: string; evidence: string[] }> = []
  const findCalls: string[][] = []
  const notices: string[] = []
  const cards = over.cards ?? []
  const prs = over.prs ?? []
  const deps: PrWatchDeps = {
    listFolders: async () => [process.cwd()],
    locate: async () => ({ roadmapDir: '/r', repoKey: 'repo', checkout: '/repo' }),
    scanCards: async () => cards,
    enabled: async () => true,
    findPrs: async (_c, branches) => {
      findCalls.push([...branches])
      const out: Record<string, WatchPr[]> = {}
      for (const b of branches) out[b] = prs.filter((p) => p.branch === b)
      return { ghAvailable: true, branches: out }
    },
    move: async (_f, slug, evidence) => {
      moves.push({ slug, evidence })
      return { ok: true, moved: true }
    },
    originRemote: async () => 'git@github.com:acme/web.git',
    resolveAlias: (k) => (k === 'synthetic-1' ? 'real-1' : k),
    notify: (n) => notices.push(n.title),
    ...over
  }
  return { deps, moves, findCalls, notices }
}

const inProgress = (slug: string, extra: Partial<WatchCard> = {}): WatchCard => ({
  slug,
  id: slug.toUpperCase(),
  status: 'in-progress',
  executedIn: `card/${slug}`,
  substrate: 'worktree',
  ...extra
})

describe('runPrWatchPass', () => {
  it('moves a card whose branch has an open PR (AC-2), with one notice', async () => {
    const { deps, moves, notices } = makeDeps({
      cards: [inProgress('t5'), inProgress('t6')],
      prs: [{ number: 48, branch: 'card/t5', state: 'OPEN', isDraft: false }]
    })
    expect(await runPrWatchPass(deps)).toBe(1)
    expect(moves).toEqual([{ slug: 't5', evidence: ['pr:#48'] }])
    expect(notices).toEqual(['Moved T5 to Review — PR #48 opened'])
  })

  it('a session card on the folder branch is left to the hook: no gh call, no move (A-13)', async () => {
    const { deps, moves, findCalls } = makeDeps({
      cards: [inProgress('t5', { substrate: 'session', executedIn: 'main' })],
      prs: [{ number: 12, branch: 'main', state: 'OPEN', isDraft: false }]
    })
    expect(await runPrWatchPass(deps)).toBe(0)
    expect(findCalls).toEqual([])
    expect(moves).toEqual([])
  })

  it('a closed or merged PR moves nothing', async () => {
    const { deps, moves } = makeDeps({
      cards: [inProgress('t5')],
      prs: [
        { number: 48, branch: 'card/t5', state: 'CLOSED', isDraft: false },
        { number: 49, branch: 'card/t5', state: 'MERGED', isDraft: false }
      ]
    })
    expect(await runPrWatchPass(deps)).toBe(0)
    expect(moves).toEqual([])
  })

  it('no candidate card means no gh call at all (AC-7)', async () => {
    const { deps, findCalls } = makeDeps({
      cards: [
        { slug: 'a', status: 'review', executedIn: 'card/a' },
        { slug: 'b', status: 'in-progress' }
      ]
    })
    await runPrWatchPass(deps)
    expect(findCalls).toEqual([])
  })

  it('the switch off skips the repo before gh (AC-6)', async () => {
    const { deps, findCalls, moves } = makeDeps({
      cards: [inProgress('t5')],
      prs: [{ number: 48, branch: 'card/t5', state: 'OPEN', isDraft: false }],
      enabled: async () => false
    })
    await runPrWatchPass(deps)
    expect(findCalls).toEqual([])
    expect(moves).toEqual([])
  })

  it('gh unavailable moves nothing', async () => {
    const { deps, moves } = makeDeps({
      cards: [inProgress('t5')],
      findPrs: async () => ({ ghAvailable: false, branches: {} })
    })
    await runPrWatchPass(deps)
    expect(moves).toEqual([])
  })

  it('two folders of one repo are asked once', async () => {
    const { deps, findCalls } = makeDeps({
      cards: [inProgress('t5')],
      listFolders: async () => [process.cwd(), process.cwd()]
    })
    await runPrWatchPass(deps)
    expect(findCalls).toHaveLength(1)
  })
})

describe('handlePrCreateHook', () => {
  const body = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    session_id: 'real-1',
    cwd: '/repo/.claude/worktrees/t5',
    tool_input: { command: 'gh pr create --fill' },
    tool_response: { stdout: 'https://github.com/acme/web/pull/48\n', stderr: '' },
    ...over
  })
  const bound = inProgress('t5', { session: 'synthetic-1' })

  it('moves the card bound to the session through the synthetic re-key (AC-1)', async () => {
    const { deps, moves, notices } = makeDeps({ cards: [bound] })
    expect(await handlePrCreateHook(body(), deps)).toBe(true)
    expect(moves).toEqual([{ slug: 't5', evidence: ['pr:#48'] }])
    expect(notices).toHaveLength(1)
  })

  it('another Bash command does nothing', async () => {
    const { deps, moves } = makeDeps({ cards: [bound] })
    expect(await handlePrCreateHook(body({ tool_input: { command: 'gh pr view 48' } }), deps)).toBe(
      false
    )
    expect(moves).toEqual([])
  })

  it('no PR URL in the output does nothing', async () => {
    const { deps, moves } = makeDeps({ cards: [bound] })
    await handlePrCreateHook(body({ tool_response: { stdout: '', stderr: 'failed' } }), deps)
    expect(moves).toEqual([])
  })

  it("a PR of another repo never moves this repo's card", async () => {
    const { deps, moves } = makeDeps({ cards: [bound] })
    await handlePrCreateHook(
      body({ tool_response: 'https://github.com/acme/api-gateway/pull/7' }),
      deps
    )
    expect(moves).toEqual([])
  })

  it('a session with no card, or the switch off, does nothing', async () => {
    const a = makeDeps({ cards: [bound] })
    await handlePrCreateHook(body({ session_id: 'real-9' }), a.deps)
    expect(a.moves).toEqual([])
    const b = makeDeps({ cards: [bound], enabled: async () => false })
    await handlePrCreateHook(body(), b.deps)
    expect(b.moves).toEqual([])
  })
})

describe('the Review switch is keyed by the main checkout', () => {
  // The poll and the hook read the switch for `locate(folder).checkout`, so the panel must read
  // and write the same key, even for a worktree outside `.claude/worktrees/`.
  function switchDeps(): { deps: ReviewSwitchDeps; store: Map<string, boolean> } {
    const store = new Map<string, boolean>()
    return {
      store,
      deps: {
        checkoutOf: async (folder) => (folder === '/elsewhere/feat-x' ? '/repo' : folder),
        get: async (key) => store.get(key) ?? true,
        set: async (key, enabled) => {
          store.set(key, enabled)
        }
      }
    }
  }

  it('a board in a worktree writes the main checkout record', async () => {
    const { deps, store } = switchDeps()
    expect(await setReviewOnPrOpenFor('/elsewhere/feat-x', false, deps)).toBe(false)
    expect([...store]).toEqual([['/repo', false]])
  })

  it('a board in a worktree reads what the main checkout holds', async () => {
    const { deps, store } = switchDeps()
    store.set('/repo', false)
    expect(await getReviewOnPrOpenFor('/elsewhere/feat-x', deps)).toBe(false)
  })
})
