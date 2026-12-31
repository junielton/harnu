// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import RoadmapBoard from '../src/renderer/src/components/RoadmapBoard.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { stubTakeoverShellTargets } from './helpers/takeover-shell-stub'

/**
 * T545 F7: the board's Dispatch on a card of another client. That client can refuse the launch after the
 * row exists (a folder Codex does not trust): the card then stays where it was, the reserved grant unit
 * comes back, and a worktree cut for it goes away. Claude's cards bind at once, as before.
 */

const REPO = '/work/acme'
const WT = '/work/acme/.claude/worktrees/card-fix'
const WHY = 'Codex would save this folder as trusted'

let pinia: Pinia
let api: Record<string, ReturnType<typeof vi.fn>>

function card(over: Record<string, unknown> = {}) {
  return {
    id: 'BUG-1',
    slug: 'fix',
    title: 'Fix it',
    status: 'ready',
    rawStatus: 'ready',
    column: 'ready',
    blocked: false,
    evidence: [],
    deps: [],
    kind: 'bug',
    complexity: 'direct',
    priority: 'high',
    provenance: { author: 'human', at: '2026-12-31T00:00:00Z' },
    body: 'Body.',
    malformed: false,
    provider: 'codex',
    ...over
  }
}

function setup(cards: unknown[], created: { createdBranch: string | null } | null = null): void {
  pinia = createPinia()
  setActivePinia(pinia)
  api = {
    roadmapLoad: vi.fn(async () => ({ repoKey: 'acme', cards })),
    worktreeBranches: vi.fn(async () => []),
    roadmapPlanDispatch: vi.fn(async () => ({
      ok: true,
      mode: 'auto',
      prompt: 'read the card',
      grantId: 'grant-1',
      grantBudgetRemaining: 2
    })),
    roadmapResolveRouting: vi.fn(async () => ({ model: 'sonnet', effort: 'high' })),
    roadmapBindSession: vi.fn(async () => ({ ok: true })),
    worktreeCreate: vi.fn(async () => ({
      path: WT,
      branch: 'card/fix',
      base: 'main',
      adopted: { path: WT, gitBranch: 'card/fix' },
      warnings: [],
      ...created
    })),
    worktreeRemove: vi.fn(async () => ({ alreadyGone: false }))
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, k: string) =>
      k in t ? t[k] : k.startsWith('on') ? () => () => {} : (t[k] = vi.fn(async () => null))
  })
  localStorage.clear()
  stubTakeoverShellTargets()
}

beforeEach(() => setup([card()]))
afterEach(() => {
  document.body.innerHTML = ''
})

async function dispatchFromBoard(): Promise<{ w: VueWrapper; row: () => string }> {
  const sessions = useSessionsStore()
  sessions.registerFolderImmediate({ path: REPO, gitBranch: 'main' })
  const w = mount(RoadmapBoard, {
    props: { folderPath: REPO, hostFolder: REPO, repoLabel: 'acme' },
    global: { plugins: [pinia, i18n] },
    attachTo: document.body
  })
  await flushPromises()
  await w
    .findAll('button')
    .find((b) => b.text().trim() === 'Dispatch')!
    .trigger('click')
  await flushPromises()
  return { w, row: () => sessions.folders.flatMap((f) => f.sessions)[0]!.sessionId }
}

describe('the board waits for another client’s launch (T545 F7)', () => {
  it('refused: the card is not bound, its row goes and the grant unit comes back', async () => {
    const { w, row } = await dispatchFromBoard()
    expect(api.roadmapBindSession).not.toHaveBeenCalled()
    useSessionsStore().beginLaunch(row())(true, WHY)
    await flushPromises()
    expect(api.roadmapBindSession).not.toHaveBeenCalled()
    expect(useSessionsStore().folders.flatMap((f) => f.sessions)).toEqual([])
    expect(api.roadmapReleaseDispatch).toHaveBeenCalledTimes(1)
    expect(api.worktreeRemove).not.toHaveBeenCalled()
    w.unmount()
  })

  it('started: the card is bound to it', async () => {
    const { w, row } = await dispatchFromBoard()
    const id = row()
    useSessionsStore().beginLaunch(id)(false)
    await flushPromises()
    expect(api.roadmapBindSession).toHaveBeenCalledWith(
      expect.objectContaining({ folder: REPO, slug: 'fix', sessionId: id })
    )
    w.unmount()
  })

  it.each([
    ['card/fix', true],
    [null, false]
  ])('refused in a worktree cut for it (branch made: %s): it goes away', async (branch, del) => {
    setup([card({ substrate: 'worktree' })], { createdBranch: branch })
    const { w, row } = await dispatchFromBoard()
    useSessionsStore().beginLaunch(row())(true, WHY)
    await flushPromises()
    expect(api.worktreeRemove).toHaveBeenCalledWith({
      repoPath: REPO,
      worktreePath: WT,
      force: true,
      deleteBranch: del
    })
    expect(api.roadmapBindSession).not.toHaveBeenCalled()
    w.unmount()
  })

  it('a Claude card is bound at once, as before', async () => {
    setup([card({ provider: undefined })])
    const { w } = await dispatchFromBoard()
    expect(api.roadmapBindSession).toHaveBeenCalledTimes(1)
    w.unmount()
  })
})
