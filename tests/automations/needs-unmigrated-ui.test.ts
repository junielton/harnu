// @vitest-environment jsdom
/**
 * Automations P4, mission step stp-12, ac-1 (delta 1): the unmigrated entries' row on screen.
 * **Show file** asks main to show the file; **Remove** asks for a confirm first, and only the
 * confirm's own button reaches main. The Your move card's Remove opens the same confirm.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { questionOf } from '../../src/renderer/src/components/AutomationsNeedsYou.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import { buttonsFor } from '../../src/renderer/src/lib/your-move-view'
import type { Translate } from '../../src/renderer/src/lib/automations-view'
import type { NeedsRow } from '../../src/preload'
import type { CardView } from '../../src/main/your-move/core'

const sessionsFake = vi.hoisted(() => ({
  folders: [] as unknown[],
  allSessions: [] as unknown[],
  sessionIndex: new Map(),
  rowIdOf: (id: string) => id,
  activateSession: vi.fn((_id: string) => true)
}))
vi.mock('../../src/renderer/src/stores/sessions', () => ({ useSessionsStore: () => sessionsFake }))
vi.mock('../../src/renderer/src/stores/missions', () => ({
  useMissionsStore: () => ({ openMissionDropdown: vi.fn() })
}))

const NOW = 1_800_000_000_000

const ROW: NeedsRow = {
  id: 'unmigrated',
  kind: 'unmigrated',
  tone: 'red',
  since: NOW - 60_000,
  subjects: [],
  actions: ['showFile', 'removeUnmigrated'],
  text: { key: 'automations.needs.unmigrated', params: { n: '2' } },
  ask: '2 old entries could not be moved to Automations'
}

function stubApi(needs: NeedsRow[]): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    automationsList: vi.fn(async () => ({ items: [] })),
    automationsNeeds: vi.fn(async () => needs),
    automationsNeedsAct: vi.fn(async () => ({ ok: true })),
    onAutomationsChanged: vi.fn(() => () => {}),
    onAutomationsNeedsChanged: vi.fn(() => () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target: Record<string, unknown>, key: string) {
      if (key in target) return target[key]
      return key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    }
  })
  return api as unknown as Record<string, ReturnType<typeof vi.fn>>
}

const mounted: VueWrapper[] = []
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await flushPromises()
}
async function open(): Promise<VueWrapper> {
  const w = mount(AutomationsView, { global: { plugins: [i18n] }, attachTo: document.body })
  mounted.push(w)
  await settle()
  return w
}
const row = () => document.querySelector('[data-dsqa-part="needs-row"][data-row-id="unmigrated"]')
const button = (label: string): HTMLButtonElement | undefined =>
  [
    ...(row()?.querySelectorAll<HTMLButtonElement>('[data-dsqa-part="needs-actions"] button') ?? [])
  ].find((b) => b.textContent?.trim() === label)
/** Click like `needs-you.test.ts` does: through the wrapper (a bare `.click()` misses here). */
async function press(w: VueWrapper, selector: string): Promise<void> {
  await w.find(selector).trigger('click')
  await settle()
}
const confirmButton = (): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>('[data-test="unmigrated-confirm"]')

beforeEach(() => {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  localStorage.clear()
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
  vi.useRealTimers()
  i18n.global.locale.value = 'en'
})

describe('the unmigrated entries row', () => {
  it('reads with its count, in the singular for one, in both locales', () => {
    const t = i18n.global.t as unknown as Translate
    expect(questionOf(ROW, t)).toBe('2 old entries could not be moved to Automations')
    const one = { ...ROW, text: { key: ROW.text.key, params: { n: '1' } } }
    expect(questionOf(one, t)).toBe('1 old entry could not be moved to Automations')
    i18n.global.locale.value = 'pt-BR'
    expect(questionOf(ROW, t)).not.toBe(ROW.text.key)
    expect(questionOf(ROW, t)).toContain('2')
  })

  it('shows Show file then Remove, Remove last, and is red', async () => {
    stubApi([ROW])
    await open()
    const r = row()!
    const labels = [...r.querySelectorAll('[data-dsqa-part="needs-actions"] button')].map((b) =>
      b.textContent?.trim()
    )
    expect(labels).toEqual(['Show file', 'Remove'])
    expect(r.querySelector('[data-dsqa-part="state-dot"]')?.classList.contains('bg-red')).toBe(true)
  })

  it('Show file asks main to show the file', async () => {
    const api = stubApi([ROW])
    const w = await open()
    expect(button('Show file')).toBeDefined()
    await press(w, '[data-action="showFile"]')
    expect(api.automationsNeedsAct).toHaveBeenCalledWith({
      rowId: 'unmigrated',
      action: 'showFile'
    })
  })

  it('Remove asks first; Cancel does nothing, the confirm removes', async () => {
    const api = stubApi([ROW])
    const w = await open()
    expect(button('Remove')).toBeDefined()
    await press(w, '[data-action="removeUnmigrated"]')
    expect(api.automationsNeedsAct).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Remove 2 old entries?')
    document.querySelector<HTMLButtonElement>('[data-test="unmigrated-cancel"]')!.click()
    await settle()
    expect(confirmButton()).toBeNull()
    expect(api.automationsNeedsAct).not.toHaveBeenCalled()

    await press(w, '[data-action="removeUnmigrated"]')
    confirmButton()!.click()
    await settle()
    expect(api.automationsNeedsAct).toHaveBeenCalledWith({
      rowId: 'unmigrated',
      action: 'removeUnmigrated'
    })
    expect(confirmButton()).toBeNull()
  })

  it('a refused Remove keeps the confirm open, with the reason in the strip', async () => {
    const api = stubApi([ROW])
    api.automationsNeedsAct.mockResolvedValueOnce({ ok: false, error: 'WRITE_FAILED' })
    const w = await open()
    await press(w, '[data-action="removeUnmigrated"]')
    confirmButton()!.click()
    await settle()
    expect(api.automationsNeedsAct).toHaveBeenCalledTimes(1)
    expect(confirmButton()).not.toBeNull()
    expect(useAutomationsStore().refused).not.toBeNull()
  })

  it('the Your move card offers Remove, which opens the same confirm instead of removing', async () => {
    const card = {
      id: 'c1',
      source: 'automations',
      kind: 'do',
      needs: { rowId: 'unmigrated', action: 'removeUnmigrated' }
    } as unknown as CardView
    const [b] = buttonsFor(card)
    expect(b.labelKey).toBe('automations.needs.remove')
    const api = stubApi([ROW])
    await open()
    const res = await useAutomationsStore().act('unmigrated', 'removeUnmigrated')
    await settle()
    expect(res).toBeNull()
    expect(api.automationsNeedsAct).not.toHaveBeenCalled()
    expect(confirmButton()).not.toBeNull()
  })
})

describe('the old entries row, in the copy deck and design.md', () => {
  it('is in PRD §7.15 as phase 4 rows, in §8.2 with its buttons, and named in design.md', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const root = join(__dirname, '..', '..')
    const prd = readFileSync(join(root, 'docs/prds/automations.md'), 'utf8')
    const design = readFileSync(join(root, 'design.md'), 'utf8')
    const deck: Record<string, string> = {
      'automations.needs.unmigrated': '{n} old entries could not be moved to Automations',
      'automations.needs.showFile': 'Show file',
      'automations.needs.remove': 'Remove',
      'automations.unmigrated.title': 'Remove {n} old entries?'
    }
    for (const [key, english] of Object.entries(deck)) {
      const line = prd.split('\n').find((l) => l.startsWith(`| \`${key}\` `))
      expect(line, key).toBeDefined()
      const cells = line!.split('|').map((c) => c.trim())
      expect(cells[2], key).toBe(english)
      expect(cells[4], key).toBe('4')
    }
    expect(prd).toMatch(/kept in `unmigrated` and shown in Needs you\. The row is red/)
    expect(prd).toContain('**Show file**')
    expect(design).toContain('`automations.needs.unmigrated`')
    expect(design).toContain('`automations.unmigrated.title`')
  })
})
