// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { defineComponent, h } from 'vue'
import UnmanagedBadge from '../src/renderer/src/components/UnmanagedBadge.vue'
import SettingsDialog from '../src/renderer/src/components/SettingsDialog.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { i18n } from '@renderer/i18n'
import {
  UNMANAGED_CLIENTS_KEY,
  UNMANAGED_DISCUSSION_URL,
  setUnmanagedClientsEnabled,
  unmanagedClientsEnabled
} from '../src/renderer/src/lib/unmanaged-clients'

/**
 * T544 (spec docs/specs/2026-12-09-t544-terminal-only-tier/spec.md, AC-7, AC-8): the Unmanaged badge
 * says what Harnu does not do and, on click only, opens the public discussion without selecting the
 * row it sits in; Settings → General carries the off-by-default switch and the same link.
 */

let openExternal: ReturnType<typeof vi.fn>

beforeEach(() => {
  setActivePinia(createPinia())
  openExternal = vi.fn(async () => undefined)
  const api = new Proxy(
    {},
    {
      get: (_t, key) => (key === 'shellOpenExternal' ? openExternal : vi.fn(async () => undefined))
    }
  )
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(window as any).api = api
  localStorage.removeItem(UNMANAGED_CLIENTS_KEY)
  setUnmanagedClientsEnabled(false)
})
afterEach(() => {
  localStorage.removeItem(UNMANAGED_CLIENTS_KEY)
})

describe('UnmanagedBadge', () => {
  it('click opens the discussion', async () => {
    const rowClick = vi.fn()
    const Row = defineComponent({
      setup: () => () =>
        h('button', { onClick: rowClick }, [h(UnmanagedBadge, { client: 'Codex' })])
    })
    const wrapper = mount(Row, { global: { plugins: [i18n] } })
    const badge = wrapper.get('[data-unmanaged-badge]')
    expect(badge.text()).toBe('Unmanaged')
    const hint = 'Unmanaged: no state, no approvals. Click to ask for full Codex support.'
    expect(badge.attributes('title')).toBe(hint)
    expect(badge.attributes('aria-label')).toBe(hint)
    expect(badge.attributes('role')).toBe('button')
    expect(openExternal).not.toHaveBeenCalled()

    await badge.trigger('click')
    expect(openExternal).toHaveBeenCalledWith(UNMANAGED_DISCUSSION_URL)
    expect(rowClick).not.toHaveBeenCalled()
  })
})

describe('Settings → General', () => {
  it('the setting defaults off and persists', async () => {
    useUiStore().openDialog('settings')
    const wrapper = mount(SettingsDialog, {
      global: { plugins: [i18n], stubs: { teleport: true } }
    })
    await flushPromises()
    const row = wrapper.get('[data-test="settings-unmanaged-clients"]')
    expect(row.text()).toContain('Show other agent CLIs as Unmanaged')
    const toggle = row.get('[role="switch"]')
    expect(toggle.attributes('aria-checked')).toBe('false')

    await toggle.trigger('click')
    expect(unmanagedClientsEnabled.value).toBe(true)
    expect(localStorage.getItem(UNMANAGED_CLIENTS_KEY)).toBe('true')

    const link = row.get('[data-test="settings-unmanaged-link"]')
    expect(link.text()).toBe('Tell us which CLI you want supported')
    await link.trigger('click')
    expect(openExternal).toHaveBeenCalledWith(UNMANAGED_DISCUSSION_URL)
  })
})
