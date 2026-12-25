// @vitest-environment jsdom
/**
 * Automations P4 S-8 (leader note 1) — the takeover mounts the automation dialog. **New** on the
 * main screen, **Edit** and **Delete** on an automation's details, and **New here** on a project's
 * details each set the store's one `dialog` state; this checks the dialog then really opens over
 * the screen, rather than the state changing with nothing drawn (design.md §6 "Automation
 * dialog", "Delete", "Project detail").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import type { AutomationView } from '../../src/preload'

const NOW = Date.UTC(2026, 11, 9, 12, 0)

function auto(id: string, folders: string[]): AutomationView {
  return {
    id,
    name: id,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'Check the build.' },
    folders,
    mode: 'observe',
    model: 'sonnet',
    effort: 'high',
    timeoutSeconds: 1200,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'failure',
    perFolder: Object.fromEntries(folders.map((f) => [f, { failureStreak: 0, seenKeys: [] }])),
    projects: folders.map((folder) => ({ folder, running: false, usefulThisWeek: 0 })),
    days: Array.from({ length: 14 }, (_, i) => ({
      date: `2026-11-${String(26 + i).padStart(2, '0')}`,
      useful: 0,
      nothing: 0,
      failed: 0,
      skipped: 0,
      unknown: 0
    })),
    usefulThisWeek: 0
  } as unknown as AutomationView
}

const ITEMS = [auto('nightly-check', ['/work/api-gateway']), auto('pr-sweep', ['/work/portal'])]

function stubApi(): void {
  const api: Record<string, unknown> = {
    automationsList: vi.fn(async () => ({ items: ITEMS })),
    automationsNeeds: vi.fn(async () => []),
    automationsRuns: vi.fn(async () => []),
    automationsProjectRuns: vi.fn(async () => []),
    skillsAvailable: vi.fn(async () => []),
    onAutomationsChanged: vi.fn(() => () => {}),
    onAutomationsNeedsChanged: vi.fn(() => () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target, key: string) {
      return key in target ? target[key] : () => () => {}
    }
  })
}

const mounted: VueWrapper[] = []

async function open(): Promise<VueWrapper> {
  stubApi()
  const w = mount(AutomationsView, { global: { plugins: [i18n] } })
  mounted.push(w)
  for (let i = 0; i < 4; i++) await flushPromises()
  return w
}

const body = (): DOMWrapper<Element> => new DOMWrapper(document.body)
const action = (name: string): DOMWrapper<Element> =>
  body().get(`#takeover-shell-actions [data-action="${name}"]`)
const dialogTitle = (): string | undefined =>
  body()
    .findAll('[role="dialog"], [role="alertdialog"]')
    .map((d) => d.text())
    .find((text) => text.length > 0)

beforeEach(() => {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  localStorage.clear()
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
  vi.useRealTimers()
})

describe('the takeover mounts the automation dialog', () => {
  it('New on the main screen opens "New automation"', async () => {
    await open()
    expect(body().find('[data-test="save"]').exists()).toBe(false)
    await body().get('#takeover-shell-actions [data-dsqa-part="new-button"]').trigger('click')
    await body().get('#takeover-shell-actions [data-new="automation"]').trigger('click')
    await flushPromises()
    await body().get('[data-menu-item="automation"]').trigger('click')
    await flushPromises()
    expect(dialogTitle()).toContain('New automation')
    expect(body().find('[data-test="save"]').exists()).toBe(true)
  })

  it('Edit on an automation opens "Edit {name}" with its fields', async () => {
    await open()
    useAutomationsStore().open('automation', 'nightly-check')
    await flushPromises()
    await action('edit').trigger('click')
    await flushPromises()
    expect(dialogTitle()).toContain('Edit nightly-check')
    const name = body().get<HTMLInputElement>('input[data-test="name"], [role="dialog"] input')
    expect(name.element.value).toBe('nightly-check')
  })

  it('Delete on an automation opens "Delete {name}?"', async () => {
    await open()
    useAutomationsStore().open('automation', 'pr-sweep')
    await flushPromises()
    await action('delete').trigger('click')
    await flushPromises()
    expect(dialogTitle()).toContain('Delete pr-sweep?')
    expect(body().find('[data-test="delete-confirm"]').exists()).toBe(true)
  })

  it('New here on a project opens the dialog with that project filled in', async () => {
    await open()
    useAutomationsStore().open('project', '/work/portal')
    await flushPromises()
    await action('new-here').trigger('click')
    await flushPromises()
    await body().get('[data-menu-item="automation"]').trigger('click')
    await flushPromises()
    expect(dialogTitle()).toContain('New automation')
    const chips = body()
      .findAll('[data-test="project-chip"]')
      .map((c) => c.text())
    expect(chips).toEqual([expect.stringContaining('portal')])
  })

  it('Cancel closes the dialog and leaves the screen where it was', async () => {
    await open()
    useAutomationsStore().open('automation', 'nightly-check')
    await flushPromises()
    await action('edit').trigger('click')
    await flushPromises()
    await body().get('[data-test="cancel"]').trigger('click')
    await flushPromises()
    expect(body().find('[data-test="save"]').exists()).toBe(false)
    expect(useAutomationsStore().nav).toEqual({ view: 'automation', id: 'nightly-check' })
  })
})
