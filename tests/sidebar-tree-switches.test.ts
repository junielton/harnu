// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import SettingsDialog from '../src/renderer/src/components/SettingsDialog.vue'
import { useSettingsStore } from '../src/renderer/src/stores/settings'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { i18n } from '@renderer/i18n'

/**
 * Sidebar tree switches, slice S-1 (spec 2026-12-09-sidebar-tree-switches): the Settings → Sidebar tab with
 * three opt-in switches, and the first of them, Deeper indent.
 */

beforeEach(() => {
  localStorage.clear()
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
