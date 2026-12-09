// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setActivePinia, createPinia } from 'pinia'
import { densityMetrics, type SidebarDensity } from '../src/renderer/src/components/sidebar-density'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import SettingsDialog from '../src/renderer/src/components/SettingsDialog.vue'
import { useSettingsStore } from '../src/renderer/src/stores/settings'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { i18n } from '@renderer/i18n'

/**
 * Sidebar tree switches, slice S-1 (spec 2026-12-09-sidebar-tree-switches): the Settings → Sidebar tab with
 * three opt-in switches, and the first of them, Deeper indent.
 */

const read = (rel: string): string => readFileSync(resolve(__dirname, '..', rel), 'utf8')
const DENSITIES: SidebarDensity[] = ['comfortable', 'compact']

/** The px value a custom property takes inside the CSS rule opened by `selector` (main.css). */
function cssVar(css: string, selector: string, name: string): number {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`no rule for ${selector}`)
  const block = css.slice(start, css.indexOf('}', start))
  const m = new RegExp(`${name}:\\s*([0-9.]+)px`).exec(block)
  if (!m) throw new Error(`${selector} sets no ${name}`)
  return Number(m[1])
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-sidebar-indent')
  setActivePinia(createPinia())
  // Any `window.api.*` the big dialog touches on mount resolves to nothing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(window as any).api = new Proxy({}, { get: () => vi.fn(async () => undefined) })
})

async function mountSidebarTab() {
  const wrapper = mount(SettingsDialog, { global: { plugins: [i18n], stubs: { teleport: true } } })
  // The dialog reads the requested tab when it opens, so open it after mounting.
  useUiStore().openSettings('sidebar')
  await flushPromises()
  return wrapper
}

describe('settings tab defaults', () => {
  it('opens on a Sidebar tab, listed right after Appearance', async () => {
    const wrapper = await mountSidebarTab()
    const tabs = wrapper.findAll('[role="tab"]').map((t) => t.text())
    expect(tabs).toContain('Sidebar')
    expect(tabs.indexOf('Sidebar')).toBe(tabs.indexOf('Appearance') + 1)
  })

  it('shows three switches, all off on a fresh profile', async () => {
    const wrapper = await mountSidebarTab()
    const switches = wrapper.findAll('[role="switch"]')
    expect(switches.map((s) => s.attributes('aria-label'))).toEqual([
      'Deeper indent',
      'Group worktrees under main',
      'Show state on the Worktrees row'
    ])
    expect(switches.map((s) => s.attributes('aria-checked'))).toEqual(['false', 'false', 'false'])
    const store = useSettingsStore()
    expect(store.sidebarDeeperIndent).toBe(false)
    expect(store.sidebarGroupWorktrees).toBe(false)
    expect(store.sidebarWorktreeRail).toBe(false)
  })

  it('disables the third switch while the second is off, and enables it once the second is on', async () => {
    const wrapper = await mountSidebarTab()
    const third = () => wrapper.get('[role="switch"][aria-label="Show state on the Worktrees row"]')
    expect(third().attributes('disabled')).toBeDefined()
    await wrapper.get('[role="switch"][aria-label="Group worktrees under main"]').trigger('click')
    expect(useSettingsStore().sidebarGroupWorktrees).toBe(true)
    expect(third().attributes('disabled')).toBeUndefined()
  })
})

describe('switches off keep main', () => {
  const css = read('src/renderer/src/styles/main.css')

  it('keeps the checkout and session padding at 14 and 24 px in both densities', () => {
    for (const d of DENSITIES) {
      expect(densityMetrics(d).checkoutIndent, d).toBe(14)
      expect(densityMetrics(d).sessionIndent, d).toBe(24)
      expect(densityMetrics(d, false).sessionIndent, d).toBe(24)
    }
  })

  it('keeps the guide at 20 px and the session bar at 19.5 px', () => {
    expect(cssVar(css, ':root', '--sidebar-guide-left')).toBe(20)
    expect(cssVar(css, ':root', '--sidebar-bar-left')).toBe(19.5)
    expect(cssVar(css, ':root', '--sidebar-focus-left')).toBe(19)
  })

  it('puts no attribute on <html> while the switch is off', () => {
    useSettingsStore()
    expect(document.documentElement.hasAttribute('data-sidebar-indent')).toBe(false)
  })
})

describe('deeper indent geometry', () => {
  const css = read('src/renderer/src/styles/main.css')
  const deeper = ":root[data-sidebar-indent='deeper']"

  it('puts checkouts at 18 px and sessions at 28 px in both densities', () => {
    for (const d of DENSITIES) {
      expect(densityMetrics(d, true).checkoutIndent, d).toBe(18)
      expect(densityMetrics(d, true).sessionIndent, d).toBe(28)
    }
  })

  it('moves the guide to 24 px and the session bar to 23.5 px, centred on the guide', () => {
    const guide = cssVar(css, deeper, '--sidebar-guide-left')
    const bar = cssVar(css, deeper, '--sidebar-bar-left')
    const focus = cssVar(css, deeper, '--sidebar-focus-left')
    expect(guide).toBe(24)
    expect(bar).toBe(23.5)
    // The guide is 1 px wide, the hover and selected bar 2 px, the keyboard-focus bar 3 px.
    expect(bar + 1).toBe(guide + 0.5)
    expect(focus + 1.5).toBe(guide + 0.5)
  })

  it('has the guide and every session bar read the variables, not a literal', () => {
    // The `left` property only: `--sidebar-guide-left: 20px` is the variable's own default.
    for (const literal of [/(^|[\s{;])left:\s*(20|19\.5|19)px/m, /inset:\s*0 auto 0 20px/]) {
      expect(css, String(literal)).not.toMatch(literal)
    }
    expect(css).toContain('var(--sidebar-guide-left)')
    expect(css).toContain('var(--sidebar-bar-left)')
    expect(css).toContain('var(--sidebar-focus-left)')
  })

  it('reads the switch from the settings store and the rows from densityMetrics', () => {
    const tree = read('src/renderer/src/components/SidebarTreeFolder.vue')
    const folder = read('src/renderer/src/components/SidebarFolder.vue')
    for (const src of [tree, folder]) {
      expect(src).toMatch(
        /densityMetrics\(sessions\.sidebarDensity, settings\.sidebarDeeperIndent\)/
      )
    }
    expect(tree).toContain('metrics.checkoutIndent')
    expect(tree).not.toContain("paddingLeft: '14px'")
    expect(tree).not.toContain('pl-3.5')
  })

  it('sets data-sidebar-indent on <html> while the switch is on, and removes it when off', async () => {
    const store = useSettingsStore()
    store.sidebarDeeperIndent = true
    await flushPromises()
    expect(document.documentElement.getAttribute('data-sidebar-indent')).toBe('deeper')
    store.sidebarDeeperIndent = false
    await flushPromises()
    expect(document.documentElement.hasAttribute('data-sidebar-indent')).toBe(false)
  })
})

describe('persists and i18n', () => {
  it('restores all three switches after a restart (a fresh store over the same storage)', async () => {
    const first = useSettingsStore()
    first.sidebarDeeperIndent = true
    first.sidebarGroupWorktrees = true
    first.sidebarWorktreeRail = true
    await flushPromises()

    setActivePinia(createPinia())
    const second = useSettingsStore()
    expect(second.sidebarDeeperIndent).toBe(true)
    expect(second.sidebarGroupWorktrees).toBe(true)
    expect(second.sidebarWorktreeRail).toBe(true)
    expect(document.documentElement.getAttribute('data-sidebar-indent')).toBe('deeper')
  })

  it('falls back to off on a corrupt stored value', () => {
    localStorage.setItem('om2tab.sidebarDeeperIndent', '"yes"')
    expect(useSettingsStore().sidebarDeeperIndent).toBe(false)
  })

  it('has every new string in en.json and pt-BR.json', () => {
    for (const [name, locale] of [
      ['en', en],
      ['pt-BR', ptBR]
    ] as const) {
      const tree = locale.settings.sidebarTree
      for (const key of ['deeperIndent', 'groupWorktrees', 'worktreeRail'] as const) {
        expect(tree[key].label.length, `${name} ${key}.label`).toBeGreaterThan(0)
        expect(tree[key].hint.length, `${name} ${key}.hint`).toBeGreaterThan(0)
      }
      expect(tree.treeEyebrow.length, name).toBeGreaterThan(0)
      expect(tree.worktreesEyebrow.length, name).toBeGreaterThan(0)
      expect(locale.settings.tabs.sidebar.length, name).toBeGreaterThan(0)
      expect(locale.keybindings.actions.view_settings_sidebar.length, name).toBeGreaterThan(0)
    }
    expect(en.settings.tabs.sidebar).toBe('Sidebar')
    expect(ptBR.settings.sidebarTree.deeperIndent.label).not.toBe(
      en.settings.sidebarTree.deeperIndent.label
    )
  })
})
