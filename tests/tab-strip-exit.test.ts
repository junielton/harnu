// @vitest-environment jsdom
/**
 * BUG-334 — the exit button of a tab strip (design.md §6 "Exit button"). A strip whose group is expanded to the
 * window or maximized draws it beside Split, for every kind of tab, without hover; any other strip has none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import { createLayout, openTab, type TabKind } from '../src/renderer/src/lib/tab-layout'
import { useKeybindingsStore } from '../src/renderer/src/stores/keybindings'

const FOLDER = '/work/example-web'
let w: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  // A terminal tab draws the agent chip, which subscribes to its terminal's activity.
  ;(window as unknown as { api: unknown }).api = new Proxy(
    { githubPullsUrl: vi.fn().mockResolvedValue(null) } as Record<string, unknown>,
    {
      get: (target, key: string) =>
        key in target ? target[key] : key.startsWith('on') ? () => () => {} : vi.fn()
    }
  )
})

afterEach(() => {
  w?.unmount()
  w = null
})

type Wide = 'expanded' | 'maximized' | null

function mountStrip(kind: TabKind, wide: Wide, locale: 'en' | 'pt-BR' = 'en'): VueWrapper {
  const layout = openTab(createLayout(), { kind, target: `${FOLDER}/a` })
  const i18n = createI18n({ legacy: false, locale, messages: { en, 'pt-BR': ptBR } })
  w = mount(TabStrip, {
    props: {
      group: layout.groups['g-1']!,
      tabs: layout.tabs,
      layout,
      folder: FOLDER,
      active: true,
      wide
    },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  return w
}

const KINDS: TabKind[] = ['session', 'terminal', 'browser', 'file', 'canvas']

describe('the exit button', () => {
  for (const kind of KINDS) {
    it(`a ${kind} tab: drawn while expanded or maximized, absent otherwise`, async () => {
      const strip = mountStrip(kind, null)
      expect(strip.find('[data-strip-exit]').exists()).toBe(false)
      for (const wide of ['expanded', 'maximized'] as const) {
        await strip.setProps({ wide })
        expect(strip.findAll('[data-strip-exit]')).toHaveLength(1)
      }
      await strip.setProps({ wide: null })
      expect(strip.find('[data-strip-exit]').exists()).toBe(false)
    })
  }

  it('stands outside the scrolling tab list, right before Split, and is not revealed by hover', () => {
    const strip = mountStrip('file', 'expanded')
    const exit = strip.get('[data-strip-exit]')
    expect(exit.element.closest('[data-tab-list]')).toBeNull()
    expect(exit.element.nextElementSibling?.hasAttribute('data-tab-split')).toBe(true)
    expect(exit.classes()).toContain('shrink-0')
    expect(exit.classes().filter((c) => /opacity|hidden|invisible|group-hover/.test(c))).toEqual([])
  })

  for (const [locale, messages] of [
    ['en', en],
    ['pt-BR', ptBR]
  ] as const) {
    it(`${locale}: names the state in aria-label, and the title adds the shortcut`, async () => {
      const strip = mountStrip('session', 'expanded', locale)
      const keys = useKeybindingsStore()
      const exit = (): ReturnType<VueWrapper['get']> => strip.get('[data-strip-exit]')
      const labels = {
        expanded: messages.helperPane.exitExpand,
        maximized: messages.tabs.restoreGroup
      }
      for (const wide of ['expanded', 'maximized'] as const) {
        await strip.setProps({ wide })
        const label = labels[wide]
        expect(label).toBeTruthy()
        expect(exit().attributes('aria-label')).toBe(label)
        expect(exit().attributes('title')).toBe(keys.withChord(label, 'pane.toggleMaximize'))
        expect(exit().attributes('title')).not.toBe(label)
        expect(exit().text(), 'icon only').toBe('')
      }
    })
  }

  it('a click asks to leave the state and does not take the keyboard', async () => {
    const strip = mountStrip('session', 'expanded')
    const exit = strip.get('[data-strip-exit]')
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
    exit.element.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    await exit.trigger('click', { detail: 1 })
    expect(strip.emitted('maximize')).toHaveLength(1)
    expect(strip.emitted('show')).toBeUndefined()
  })

  it('pressed from the keyboard, it hands the keyboard to what the tab shows', async () => {
    const strip = mountStrip('session', 'maximized')
    await strip.get('[data-strip-exit]').trigger('click', { detail: 0 })
    expect(strip.emitted('maximize')).toHaveLength(1)
    expect(strip.emitted('show')).toHaveLength(1)
  })
})
