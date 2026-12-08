// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import StatusFooter from '../src/renderer/src/components/StatusFooter.vue'
import { useMonitorStore } from '../src/renderer/src/stores/monitor'
import { useUsageStore } from '../src/renderer/src/stores/usage'
import { useClaudeStatusStore } from '../src/renderer/src/stores/claude-status'

/**
 * Tabs shell S-9 (delta 1): every state a footer pill showed by a colour or a dot is still visible on its icon,
 * without hovering. Memory high or critical, usage near a window's ceiling and a Claude incident colour their icon.
 * (Cleanup ready and cleaning: `status-footer-gc-pill.test.ts`; GitHub low and exhausted: `github-budget-ui.test.ts`.)
 */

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

let wrapper: VueWrapper | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

async function mountFooter(): Promise<VueWrapper> {
  wrapper = mount(StatusFooter, { global: { plugins: [i18n] }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

const item = (w: VueWrapper, name: string): Element => {
  const el = w.get(`[data-footer-item="${name}"]`).element
  return el.tagName === 'BUTTON' ? el : el.querySelector('button')!
}

describe('the footer icons keep the signals of the pills', () => {
  it('memory: amber on warning, red when critical', async () => {
    const w = await mountFooter()
    const monitor = useMonitorStore()
    const limit = 4 * 1024 ** 3
    monitor.lastHeap = {
      atMs: Date.now(),
      usedBytes: 0.75 * limit,
      limitBytes: limit,
      status: 'warn'
    }
    await flushPromises()
    expect(item(w, 'memory').classList).toContain('text-warning')
    monitor.lastHeap = {
      atMs: Date.now(),
      usedBytes: 0.9 * limit,
      limitBytes: limit,
      status: 'critical'
    }
    await flushPromises()
    expect(item(w, 'memory').classList).toContain('text-red')
    expect(item(w, 'memory').textContent).toBe('')
  })

  it('usage: accent near a window ceiling, red at it', async () => {
    const w = await mountFooter()
    const usage = useUsageStore()
    const fleet = (pct: number): unknown => ({
      totalCostUsd: 1,
      sessionCount: 1,
      fiveHour: { usedPercent: pct, resetsAtMs: Date.now() + 3_600_000 },
      sevenDay: null,
      fiveHourAtMs: Date.now(),
      sevenDayAtMs: null
    })
    ;(usage as unknown as { fleet: unknown }).fleet = fleet(85)
    await flushPromises()
    expect(item(w, 'usage').classList).toContain('text-accent')
    ;(usage as unknown as { fleet: unknown }).fleet = fleet(97)
    await flushPromises()
    expect(item(w, 'usage').classList).toContain('text-red')
    expect(item(w, 'usage').textContent).toBe('')
  })

  it('Claude status: the dot turns amber, then red, during an incident', async () => {
    const w = await mountFooter()
    const status = useClaudeStatusStore()
    const dot = (): Element => item(w, 'claude-status').querySelector('span.rounded-full')!
    ;(status as unknown as { snapshot: unknown }).snapshot = { severity: 'degraded' }
    await flushPromises()
    expect(dot().classList).toContain('bg-warning')
    ;(status as unknown as { snapshot: unknown }).snapshot = { severity: 'outage' }
    await flushPromises()
    expect(dot().classList).toContain('bg-red')
  })
})
