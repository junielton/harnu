// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import SettingsDialog from '../src/renderer/src/components/SettingsDialog.vue'
import { useUiStore, type SettingsTabId } from '../src/renderer/src/stores/ui'
import { useExperimentsStore } from '../src/renderer/src/stores/experiments'
import { i18n } from '@renderer/i18n'
import type { ExperimentDef, ExperimentsState } from '../src/shared/experiments'

/** T1088 — Settings → Experimental. The registry ships empty; these are fixtures. */

const hoisted = vi.hoisted(() => ({ registry: [] as ExperimentDef[] }))
vi.mock('../src/shared/experiments', () => ({ EXPERIMENTS: hoisted.registry }))

const FIXTURES: ExperimentDef[] = [
  {
    id: 'fixture-marks',
    nameKey: 'fixtures.marks.name',
    hintKey: 'fixtures.marks.hint',
    resultKey: 'fixtures.marks.result',
    decideBy: '2099-01-01'
  },
  {
    id: 'fixture-keys',
    nameKey: 'fixtures.keys.name',
    hintKey: 'fixtures.keys.hint',
    decideBy: '2099-01-01'
  }
]

i18n.global.mergeLocaleMessage('en', {
  fixtures: {
    marks: {
      name: 'Sample marks',
      hint: 'Paints a sample mark on a row.',
      result: 'You replied to {replied} of {total}'
    },
    keys: { name: 'Sample keys', hint: 'Copies with one sample keystroke.' }
  }
})

let main: ExperimentsState
let push: ((s: ExperimentsState) => void) | null
let set: ReturnType<typeof vi.fn>
let wrapper: VueWrapper | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  hoisted.registry.length = 0
  main = { enabled: {}, results: {} }
  push = null
  set = vi.fn(async (id: string, on: boolean) => {
    main = { ...main, enabled: { ...main.enabled, [id]: on } }
    return main
  })
  const own: Record<string, unknown> = {
    experimentsGet: vi.fn(async () => main),
    experimentsSet: set,
    onExperimentsChanged: (cb: (s: ExperimentsState) => void) => {
      push = cb
      return () => {}
    }
  }
  const api = new Proxy(own, {
    get: (t, key: string) => (key in t ? t[key] : vi.fn(async () => undefined))
  })
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

async function open(tab?: SettingsTabId): Promise<VueWrapper> {
  wrapper = mount(SettingsDialog, { global: { plugins: [i18n], stubs: { teleport: true } } })
  useUiStore().openSettings(tab)
  await flushPromises()
  return wrapper
}

const tabNames = (w: VueWrapper): string[] => w.findAll('[role="tab"]').map((b) => b.text())
const results = (w: VueWrapper): string[] => w.findAll('[role="option"]').map((b) => b.text())
const search = async (w: VueWrapper, q: string): Promise<void> => {
  await w.get('input[type="text"]').setValue(q)
}

describe('with an empty registry', () => {
  it('has no Experimental tab and search does not find one', async () => {
    const w = await open()
    expect(tabNames(w)).toContain('General')
    expect(tabNames(w)).not.toContain('Experimental')
    await search(w, 'experimental')
    expect(results(w)).not.toContain('Experimental')
  })

  it('opens General when asked for the hidden tab', async () => {
    const w = await open('experimental')
    expect(w.get('[role="tab"][aria-selected="true"]').text()).toBe('General')
  })
})

describe('with experiments', () => {
  beforeEach(() => {
    hoisted.registry.push(...FIXTURES)
  })

  it('draws one row per entry: name, sentence, a switch that is off', async () => {
    const w = await open('experimental')
    expect(tabNames(w)).toContain('Experimental')
    const rows = w.findAll('[data-test="experiment-row"]')
    expect(rows).toHaveLength(2)
    expect(rows[0].attributes('id')).toBe('set-experiment-fixture-marks')
    expect(rows[0].text()).toContain('Sample marks')
    expect(rows[0].text()).toContain('Paints a sample mark on a row.')
    for (const row of rows) {
      expect(row.get('[role="switch"]').attributes('aria-checked')).toBe('false')
    }
    expect(rows[0].get('[role="switch"]').attributes('aria-label')).toBe('Sample marks')
  })

  it('turns a switch on through main', async () => {
    const w = await open('experimental')
    await w.get('#set-experiment-fixture-keys [role="switch"]').trigger('click')
    await flushPromises()
    expect(set).toHaveBeenCalledWith('fixture-keys', true)
    expect(w.get('#set-experiment-fixture-keys [role="switch"]').attributes('aria-checked')).toBe(
      'true'
    )
  })

  it('follows a change pushed by main, as from another window', async () => {
    const w = await open('experimental')
    push!({ enabled: { 'fixture-marks': true }, results: {} })
    await flushPromises()
    expect(w.get('#set-experiment-fixture-marks [role="switch"]').attributes('aria-checked')).toBe(
      'true'
    )
    expect(useExperimentsStore().isOn('fixture-marks' as never)).toBe(true)
  })

  it('shows the result line only once there are numbers', async () => {
    const w = await open('experimental')
    expect(w.find('[data-test="experiment-result"]').exists()).toBe(false)
    push!({ enabled: {}, results: { 'fixture-marks': { replied: 41, total: 50 } } })
    await flushPromises()
    expect(w.findAll('[data-test="experiment-result"]').map((e) => e.text())).toEqual([
      'You replied to 41 of 50'
    ])
  })

  it('shows no result line for an empty set of numbers', async () => {
    const w = await open('experimental')
    push!({ enabled: {}, results: { 'fixture-marks': {} } })
    await flushPromises()
    expect(w.find('[data-test="experiment-result"]').exists()).toBe(false)
  })

  it('search finds the tab', async () => {
    const w = await open()
    await search(w, 'experimental')
    expect(results(w)).toContain('Experimental')
  })

  it('search finds each row by name and by sentence, and jumps to it', async () => {
    const w = await open()
    const only = (name: string): void => {
      expect(results(w)).toHaveLength(1)
      expect(results(w)[0]).toContain(name)
      expect(results(w)[0]).toContain('Experimental')
    }
    await search(w, 'sample keys')
    only('Sample keys')
    await search(w, 'paints a sample')
    only('Sample marks')
    await w.get('[role="option"]').trigger('click')
    await flushPromises()
    expect(w.get('[role="tab"][aria-selected="true"]').text()).toBe('Experimental')
    expect(w.get('#set-experiment-fixture-marks').classes()).toContain('anim-setting-flash')
  })
})

describe('the renderer store', () => {
  it("shows one failure toast and main's value when a switch cannot be saved", async () => {
    set.mockImplementation(async () => {
      throw new Error('EISDIR')
    })
    const store = useExperimentsStore()
    await flushPromises()
    await Promise.all([store.set('fixture-a', true), store.set('fixture-a', false)])
    expect(store.isOn('fixture-a' as never)).toBe(false)
    expect(useUiStore().toasts.map((t) => [t.kind, t.title])).toEqual([
      ['danger', "Couldn't save that switch."]
    ])
  })

  it('keeps a pushed state over an older answer to its first read', async () => {
    let answer: (s: ExperimentsState) => void = () => {}
    ;(window as unknown as { api: Record<string, unknown> }).api = {
      experimentsGet: () => new Promise<ExperimentsState>((r) => (answer = r)),
      experimentsSet: set,
      onExperimentsChanged: (cb: (s: ExperimentsState) => void) => {
        push = cb
        return () => {}
      }
    }
    const store = useExperimentsStore()
    push!({ enabled: { x: true }, results: {} })
    answer({ enabled: {}, results: {} })
    await flushPromises()
    expect(store.isOn('x' as never)).toBe(true)
  })
})
