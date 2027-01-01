// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import RoadmapBoard from '../src/renderer/src/components/RoadmapBoard.vue'
import ClaudeBootDialog from '../src/renderer/src/components/ClaudeBootDialog.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { stubTakeoverShellTargets } from './helpers/takeover-shell-stub'

/**
 * Canvas S-5, AC-22: the screens that offer a model and an effort offer the same ones, from one
 * list. The screens are mounted and read as a person reads them: the words of each choice.
 */

const MODELS = ['opus', 'sonnet', 'haiku', 'fable']
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

/** The one list as the screens read it. `other` stands it for another, to see who follows. */
const h = vi.hoisted(() => ({ other: null as { models: string[]; efforts: string[] } | null }))

vi.mock('../src/renderer/src/lib/launch-options', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/renderer/src/lib/launch-options')>()
  return {
    get LAUNCH_MODELS() {
      return h.other?.models ?? real.LAUNCH_MODELS
    },
    get LAUNCH_EFFORTS() {
      return h.other?.efforts ?? real.LAUNCH_EFFORTS
    }
  }
})
const ROUTING_KINDS = ['scout', 'bug', 'feature', 'review', 'chore']

const FOLDER = '/work/acme'

const READY_CARD = {
  id: 'T1',
  slug: 'login',
  title: 'Card login',
  status: 'ready',
  rawStatus: 'ready',
  column: 'ready',
  blocked: false,
  evidence: [],
  deps: [],
  kind: 'chore',
  complexity: 'standard',
  priority: 'high',
  provenance: { author: 'human', at: '2026-08-25T00:00:00Z' },
  body: 'Body.',
  malformed: false
}

let pinia: Pinia
const mounted: VueWrapper[] = []

beforeEach(() => {
  h.other = null
  pinia = createPinia()
  setActivePinia(pinia)
  const api: Record<string, unknown> = {
    roadmapLoad: vi.fn(async () => ({ repoKey: 'acme', cards: [READY_CARD] })),
    roadmapPlanDispatch: vi.fn(async () => ({
      ok: true,
      mode: 'confirm',
      prompt: 'Do it.',
      provenanceAuthor: 'human',
      reason: 'no-grant'
    })),
    roadmapResolveRouting: vi.fn(async () => ({ model: 'sonnet', effort: 'high' })),
    routingPolicyResolve: vi.fn(async () => ({ model: 'sonnet', effort: 'high' })),
    roadmapResolveCardRouting: vi.fn(async () => ({ model: 'sonnet', effort: 'high' })),
    worktreeBranches: vi.fn(async () => []),
    claudeConfigGetGlobal: vi.fn(async () => ({})),
    claudeConfigGetFolder: vi.fn(async () => ({})),
    claudeConfigGetResolved: vi.fn(async () => ({})),
    claudeConfigListEndpoints: vi.fn(async () => []),
    routingPolicyGetFolder: vi.fn(async () => ({}))
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, k: string) =>
      k in t ? t[k] : k.startsWith('on') ? () => () => {} : (t[k] = vi.fn(async () => null))
  })
  localStorage.clear()
  stubTakeoverShellTargets()
})

afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount()
  document.body.innerHTML = ''
})

/** The words of each choice of every radio group named `label`, on the whole page. */
function groups(label: string): string[][] {
  return [...document.querySelectorAll(`[role="radiogroup"][aria-label="${label}"]`)].map((group) =>
    [...group.querySelectorAll('[role="radio"]')].map((radio) => radio.textContent!.trim())
  )
}

const t = (key: string): string => i18n.global.t(key)

/** The roadmap board with the confirm of one card's dispatch open. */
async function openDispatchConfirm(): Promise<void> {
  const board = mount(RoadmapBoard, {
    props: { folderPath: FOLDER, hostFolder: FOLDER, repoLabel: 'acme' },
    global: { plugins: [pinia, i18n] },
    attachTo: document.body
  })
  mounted.push(board)
  await flushPromises()
  const dispatch = [...document.querySelectorAll('button')].find(
    (b) => b.textContent!.trim() === t('roadmap.card.dispatch')
  )!
  dispatch.click()
  await flushPromises()
}

/** The startup dialog of one folder: the launch form and the routing table. */
async function openStartupDialog(): Promise<void> {
  const dialog = mount(ClaudeBootDialog, {
    global: { plugins: [pinia, i18n] },
    attachTo: document.body
  })
  mounted.push(dialog)
  const ui = useUiStore()
  ui.claudeBootPath = FOLDER
  ui.dialog = 'claudeBoot'
  await flushPromises()
}

async function offeredOnBoard(): Promise<{ models: string[][]; efforts: string[][] }> {
  await openDispatchConfirm()
  return {
    models: groups(t('roadmap.dispatch.routingModel')),
    efforts: groups(t('roadmap.dispatch.routingEffort'))
  }
}

/** The canvas pane's "Model" popover, for boxes that have no planned model. */
async function offeredOnCanvas(): Promise<{ models: string[]; efforts: string[] }> {
  const { default: CanvasRunPicker } =
    await import('../src/renderer/src/components/CanvasRunPicker.vue')
  const anchor = document.body.appendChild(document.createElement('button'))
  const picker = mount(CanvasRunPicker, {
    props: { anchor },
    global: { plugins: [pinia, i18n] },
    attachTo: document.body
  })
  mounted.push(picker)
  await flushPromises()
  const words = (field: string): string[] => [
    ...[...document.querySelectorAll(`[data-canvas-run-field="${field}"] button`)].map((b) =>
      b.textContent!.trim()
    )
  ]
  return { models: words('model'), efforts: words('effort') }
}

/** Every choice of models and efforts in the dialog: the form's, then one per routing row. */
async function offeredInStartup(): Promise<{ models: string[][]; efforts: string[][] }> {
  await openStartupDialog()
  const all = (...labels: string[]): string[][] => [...new Set(labels)].flatMap(groups)
  return {
    models: all(t('claudeBoot.fields.model.label'), t('routingPolicy.modelLabel')),
    efforts: all(t('claudeBoot.fields.effort.label'), t('routingPolicy.effortLabel'))
  }
}

describe('two old screens', () => {
  it('the dispatch confirm of the roadmap board offers today’s models and efforts', async () => {
    expect(await offeredOnBoard()).toEqual({ models: [MODELS], efforts: [EFFORTS] })
  })

  it('the startup dialog and its form offer them too, each with "Inherit" first', async () => {
    const inherit = t('claudeBoot.tri.inherit')
    const models = [inherit, ...MODELS]
    const efforts = [inherit, ...EFFORTS]
    // The form's one, then the routing table: a row per kind and the default row.
    const groupsOfEach = 1 + ROUTING_KINDS.length + 1
    expect(await offeredInStartup()).toEqual({
      models: Array(groupsOfEach).fill(models),
      efforts: Array(groupsOfEach).fill(efforts)
    })
  })
})

describe('three screens, one list', () => {
  // Holds what the board's card resolves to, or the board would add that pill itself.
  const OTHER = { models: ['sonnet', 'another'], efforts: ['high', 'enormous'] }

  it('the roadmap board follows the list', async () => {
    h.other = OTHER
    expect(await offeredOnBoard()).toEqual({ models: [OTHER.models], efforts: [OTHER.efforts] })
  })

  it('the startup dialog, its form and its routing table follow it too', async () => {
    h.other = OTHER
    const offered = await offeredInStartup()
    const inherit = t('claudeBoot.tri.inherit')
    expect(offered.models).toEqual(Array(ROUTING_KINDS.length + 2).fill([inherit, ...OTHER.models]))
    expect(offered.efforts).toEqual(
      Array(ROUTING_KINDS.length + 2).fill([inherit, ...OTHER.efforts])
    )
  })

  it('the canvas popover offers today’s and follows the list too', async () => {
    expect(await offeredOnCanvas()).toEqual({ models: MODELS, efforts: EFFORTS })
    for (const w of mounted.splice(0)) w.unmount()
    document.body.innerHTML = ''
    h.other = OTHER
    expect(await offeredOnCanvas()).toEqual(OTHER)
  })
})
