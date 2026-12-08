// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import StatusFooter from '../src/renderer/src/components/StatusFooter.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useUsageStore } from '../src/renderer/src/stores/usage'
import type { SessionTelemetry } from '../src/main/statusline-parse'

/**
 * Tabs shell S-9 (delta 1): in a narrow window a chip of the footer's left side is shown whole or not at all. The
 * ones that matter least go first (lines, then effort, then cost, then context); the model goes last. Measured at
 * 800px: the lines chip was cut to a lone "+".
 *
 * jsdom has no layout: each chip's width and the room of the left side are given by `data-footer-chip` and
 * `data-footer-left`, from the widths measured live at 800px.
 */

const FOLDER = '/w/org-a/portal'
const S1 = '11111111-1111-4111-8111-111111111111'
const GAP = 12
const WIDTH: Record<string, number> = { model: 278, context: 38, effort: 59, cost: 50, lines: 26 }
let room = 478

function stubApi(): void {
  const none = (): (() => void) => () => {}
  const api: Record<string, unknown> = {
    imageCacheList: vi.fn(async () => []),
    // The footer boots the scheduler store, which reads this.
    automationsList: vi.fn(async () => ({ items: [] }))
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? none : vi.fn(async () => null)
    }
  })
}

function stubLayout(): void {
  const width = function (this: HTMLElement): number {
    const chip = this.dataset?.footerChip
    if (chip) return WIDTH[chip] ?? 0
    if (this.hasAttribute?.('data-footer-left')) return room
    return 0
  }
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(width)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(width)
}

function tele(): SessionTelemetry {
  return {
    sessionId: S1,
    cwd: FOLDER,
    modelId: 'Sonnet 5.5 (1M context)',
    modelName: 'Sonnet 5.5 (1M context)',
    costUsd: 68.7,
    linesAdded: 8,
    linesRemoved: 3,
    durationMs: null,
    contextPercent: 71,
    contextWindowSize: 1_000_000,
    exceeds200k: false,
    effortLevel: 'medium',
    thinkingEnabled: false,
    outputStyle: null,
    pr: null,
    rateLimits: { fiveHour: null, sevenDay: null },
    updatedAtMs: Date.now() - 1_000
  }
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  stubApi()
  stubLayout()
  room = 478
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function mountFooter(): Promise<VueWrapper> {
  const sessions = useSessionsStore()
  sessions.folders.push({
    path: FOLDER,
    alias: 'portal',
    expanded: true,
    sessions: [
      {
        sessionId: S1,
        projectPath: FOLDER,
        summary: 'Plan the release',
        firstPrompt: '',
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
        status: 'idle'
      } as Session
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  sessions.select(S1)
  useUsageStore().telemetryBySession = new Map([[S1, tele()]])
  wrapper = mount(StatusFooter, { global: { plugins: [i18n] }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

/** The chips on screen, in order: hidden ones (`display: none`) are not. */
function shown(w: VueWrapper): string[] {
  return [...w.element.querySelectorAll<HTMLElement>('[data-footer-chip]')]
    .filter((el) => el.style.display !== 'none')
    .map((el) => el.dataset.footerChip!)
}

function used(keys: string[]): number {
  return keys.reduce((sum, k) => sum + WIDTH[k]!, 0) + GAP * Math.max(0, keys.length - 1)
}

async function resize(w: VueWrapper, width: number): Promise<void> {
  room = width
  window.dispatchEvent(new Event('resize'))
  await flushPromises()
  await flushPromises()
  void w
}

describe('a chip of the footer is shown whole or not at all', () => {
  it('at 800px the lines chip goes, whole, and what is left fits', async () => {
    const w = await mountFooter()
    expect([...w.element.querySelectorAll('[data-footer-chip]')].length).toBe(5)
    const on = shown(w)
    expect(on).toEqual(['model', 'context', 'effort', 'cost'])
    expect(used(on)).toBeLessThanOrEqual(room)
  })

  it('narrower, the least useful go first and the model goes last', async () => {
    const w = await mountFooter()
    await resize(w, 400)
    expect(shown(w)).toEqual(['model', 'context', 'cost'])
    await resize(w, 340)
    expect(shown(w)).toEqual(['model', 'context'])
    await resize(w, 300)
    expect(shown(w)).toEqual(['model'])
    await resize(w, 200)
    expect(shown(w)).toEqual([])
  })

  it('wider again, every chip comes back', async () => {
    const w = await mountFooter()
    await resize(w, 300)
    expect(shown(w)).toEqual(['model'])
    await resize(w, 900)
    expect(shown(w)).toEqual(['model', 'context', 'effort', 'cost', 'lines'])
  })

  it('a chip that grew while hidden comes back only if it still fits, never cut', async () => {
    const w = await mountFooter()
    expect(shown(w)).not.toContain('lines')
    // Its value grows while it is hidden.
    WIDTH.lines = 60
    useUsageStore().telemetryBySession = new Map([
      [S1, { ...tele(), linesAdded: 1200, linesRemoved: 340 }]
    ])
    await flushPromises()
    // Room for the old width (26px) but not for the new one (60px).
    await resize(w, 500)
    await flushPromises()
    const on = shown(w)
    expect(used(on)).toBeLessThanOrEqual(room)
    WIDTH.lines = 26
  })
})
