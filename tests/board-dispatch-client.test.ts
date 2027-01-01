// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import RoadmapBoard from '../src/renderer/src/components/RoadmapBoard.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import { codexClientInfoForTests } from './helpers/client-infos'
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
    routingPolicyResolve: vi.fn(async () => ({ model: 'sonnet', effort: 'high' })),
    roadmapBindSession: vi.fn(async () => ({ ok: true })),
    roadmapHoldCard: vi.fn(async () => ({ ok: true, hold: 'hold-1' })),
    roadmapLetGoCard: vi.fn(async () => ({ ok: true })),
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

let pushed: Array<{ title: string; description?: string }> = []
function setupToasts(): void {
  pushed = []
  vi.spyOn(useUiStore(), 'pushToast').mockImplementation((toast) => {
    pushed.push(toast as (typeof pushed)[number])
    return ''
  })
}
const toasts = (): string[] => pushed.map((t) => t.title)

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
    setupToasts()
    const { w, row } = await dispatchFromBoard()
    expect(api.roadmapBindSession).not.toHaveBeenCalled()
    useSessionsStore().beginLaunch(row())(true, WHY)
    await flushPromises()
    expect(api.roadmapBindSession).not.toHaveBeenCalled()
    expect(useSessionsStore().folders.flatMap((f) => f.sessions)).toEqual([])
    expect(api.roadmapReleaseDispatch).toHaveBeenCalledTimes(1)
    expect(api.worktreeRemove).not.toHaveBeenCalled()
    // One notice, with the reason.
    expect(pushed).toEqual([
      expect.objectContaining({ title: "Couldn't spawn the session.", description: WHY })
    ])
    w.unmount()
  })

  it('BUG-43: a client that does not run here starts nothing, and the notice is translated', async () => {
    setupToasts()
    api.clientsList = vi.fn(async () => [
      { ...codexClientInfoForTests(), unsupportedHere: 'Windows' }
    ])
    await useClientsStore().load()
    api.roadmapPlanDispatch = vi.fn(async () => ({
      ok: false,
      code: 'client-refused',
      message: 'CLIENT_UNSUPPORTED_HERE: card "fix" asks for codex'
    }))
    const { w } = await dispatchFromBoard()
    expect(useSessionsStore().folders.flatMap((f) => f.sessions)).toEqual([])
    expect(pushed.map((t) => t.description)).toEqual(['Codex CLI does not run on Windows yet.'])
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
    expect(api.roadmapHoldCard).not.toHaveBeenCalled()
    w.unmount()
  })

  it('holds the card until it is bound, and until a refused launch is cleaned up', async () => {
    for (const refused of [false, true]) {
      setup([card({ substrate: 'worktree' })], { createdBranch: 'card/fix' })
      const { w, row } = await dispatchFromBoard()
      expect(api.roadmapHoldCard).toHaveBeenCalledWith({ folder: REPO, slug: 'fix' })
      expect(api.roadmapHoldCard!.mock.invocationCallOrder[0]).toBeLessThan(
        api.worktreeCreate!.mock.invocationCallOrder[0]!
      )
      expect(api.roadmapLetGoCard).not.toHaveBeenCalled()
      useSessionsStore().beginLaunch(row())(refused, WHY)
      await flushPromises()
      expect(api.roadmapLetGoCard).toHaveBeenCalledWith({ hold: 'hold-1' })
      const last = refused ? api.worktreeRemove! : api.roadmapBindSession!
      expect(last.mock.invocationCallOrder[0]).toBeLessThan(
        api.roadmapLetGoCard!.mock.invocationCallOrder[0]!
      )
      w.unmount()
    }
  })

  it('lets the card go when its worktree could not be made', async () => {
    setup([card({ substrate: 'worktree' })])
    api.worktreeCreate!.mockRejectedValue(new Error('no space'))
    const { w } = await dispatchFromBoard()
    expect(api.roadmapLetGoCard).toHaveBeenCalledWith({ hold: 'hold-1' })
    w.unmount()
  })

  it.each([
    ['card-starting', 'This card is already starting a session.'],
    ['card-bound', 'This card already has a session.']
  ])('a card somebody else dispatched (%s) starts nothing and says so', async (code, title) => {
    api.roadmapHoldCard!.mockResolvedValue({ ok: false, code })
    setupToasts()
    const sessions = useSessionsStore()
    const { w } = await dispatchFromBoard()
    expect(sessions.folders.flatMap((f) => f.sessions)).toEqual([])
    expect(api.roadmapReleaseDispatch).toHaveBeenCalledTimes(1)
    expect(toasts()).toEqual([title])
    w.unmount()
  })

  it('a plan refused for that reason says so', async () => {
    api.roadmapPlanDispatch!.mockResolvedValue({ ok: false, code: 'card-starting' })
    setupToasts()
    const { w } = await dispatchFromBoard()
    expect(toasts()).toEqual(['This card is already starting a session.'])
    w.unmount()
  })
})
