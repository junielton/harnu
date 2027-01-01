// @vitest-environment jsdom
/**
 * The board's Dispatch cuts a worktree too: what the create could not do must be seen there, in the
 * toast the New worktree dialog shows (spec docs/specs/2026-12-30-artifacts, S-7).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import RoadmapBoard from '../src/renderer/src/components/RoadmapBoard.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { stubTakeoverShellTargets } from './helpers/takeover-shell-stub'

const REPO = '/work/acme'
const NOT_BLOCKED =
  'Keep artifacts local: publishing is not blocked in /work/acme-wave-2 (its Claude Code settings could not be written).'

const CARD = {
  id: 'T1',
  slug: 't1-export',
  title: 'Add the export',
  status: 'ready',
  rawStatus: 'ready',
  column: 'ready',
  blocked: false,
  evidence: [],
  deps: [],
  kind: 'feature',
  complexity: 'standard',
  priority: 'high',
  substrate: 'worktree',
  provenance: { author: 'human', at: '2026-08-25T00:00:00Z' },
  body: 'Body.',
  malformed: false
}

let pinia: Pinia
let warnings: string[] = []
let mounted: VueWrapper | null = null

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  const api: Record<string, unknown> = {
    roadmapLoad: vi.fn(async () => ({ repoKey: 'acme', cards: [CARD] })),
    worktreeBranches: vi.fn(async () => []),
    roadmapPlanDispatch: vi.fn(async () => ({
      ok: true,
      mode: 'auto',
      prompt: 'Work on this card.',
      grantId: null,
      grantBudgetRemaining: null
    })),
    routingPolicyResolve: vi.fn(async () => ({ model: 'sonnet', effort: 'high' })),
    worktreeCreate: vi.fn(async () => ({
      path: '/work/acme-wave-2',
      base: 'HEAD',
      branch: 'card/t1-export',
      adopted: { path: '/work/acme-wave-2' },
      warnings
    }))
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, k: string) =>
      k in t ? t[k] : k.startsWith('on') ? () => () => {} : (t[k] = vi.fn(async () => null))
  })
  localStorage.clear()
  stubTakeoverShellTargets()
})

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.innerHTML = ''
})

async function dispatch(): Promise<ReturnType<typeof useUiStore>['toasts']> {
  mounted = mount(RoadmapBoard, {
    props: { folderPath: REPO, hostFolder: REPO, repoLabel: 'acme' },
    global: { plugins: [pinia, i18n] },
    attachTo: document.body
  })
  await flushPromises()
  await mounted
    .findAll('button')
    .find((b) => b.text() === 'Dispatch')!
    .trigger('click')
  await flushPromises()
  return useUiStore().toasts
}

describe('the board’s Dispatch into a new worktree', () => {
  it('shows the warnings of the create in a toast that stays', async () => {
    warnings = [NOT_BLOCKED]
    const shown = (await dispatch()).filter((t) => t.title === 'Worktree created with warnings')
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ kind: 'warning', timeoutMs: 0, description: NOT_BLOCKED })
  })

  it('adds no toast for a create without warnings', async () => {
    warnings = []
    const titles = (await dispatch()).map((t) => t.title)
    expect(titles).not.toContain('Worktree created with warnings')
    expect(titles).not.toContain('Worktree created')
  })
})
