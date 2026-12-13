// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import type { BrowserWindow } from 'electron'
import { i18n } from '../src/renderer/src/i18n'
import SidebarNeedsYou from '../src/renderer/src/components/SidebarNeedsYou.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { closeMcpConfirm, registerMcpConfirm } from '../src/main/mcp/confirm-resolver'
import type { ConfirmWire } from '../src/main/mcp/confirm-core'

const handlers = vi.hoisted(() => new Map<string, (event: unknown, payload?: unknown) => unknown>())

vi.mock('electron', () => ({
  app: { on: vi.fn(), removeListener: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload?: unknown) => unknown) =>
      handlers.set(channel, handler)
  }
}))

vi.mock('../src/renderer/src/lib/notification-sound', () => ({
  playNotificationSound: vi.fn()
}))

afterEach(() => {
  closeMcpConfirm()
  handlers.clear()
  vi.unstubAllGlobals()
})

it('delivers a parked MCP confirm to Needs you and settles it from the row', async () => {
  const pinia = createPinia()
  const store = useSessionsStore(pinia)
  const layout = useLayoutStore(pinia)
  layout.needsYouOpen = true
  vi.stubGlobal('api', {
    notify: vi.fn(),
    pushSend: vi.fn(),
    requestAttention: vi.fn(),
    mcpConfirmRespond: (id: string, verdict: string) =>
      Promise.resolve(handlers.get('mcp:confirm:respond')?.(undefined, { id, verdict }))
  })
  const win = {
    isDestroyed: () => false,
    isFocused: () => false,
    webContents: {
      send: (channel: string, payload: ConfirmWire) => {
        if (channel === 'mcp:confirm:pending') store.addParkedConfirm(payload)
        if (channel === 'mcp:confirm:resolved') store.removeParkedConfirm(payload.id)
      }
    }
  } as unknown as BrowserWindow
  const { confirm } = registerMcpConfirm(() => win)
  const wrapper = mount(SidebarNeedsYou, { global: { plugins: [pinia, i18n] } })
  try {
    const parked = confirm.park({
      prompt: 'Create a worktree',
      permissionMode: 'default',
      nonDefaultFlags: []
    })
    expect(parked).toMatchObject({ kind: 'live', mode: 'parked' })
    if (parked.kind !== 'live') throw new Error('MCP confirm did not park')
    await flushPromises()

    expect(wrapper.get('[data-dock="needs-you"]').text()).toContain('Create a worktree')
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('Create a worktree'))!
      .trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Deny')!
      .trigger('click')
    await expect(parked.settled).resolves.toMatchObject({ verdict: 'deny' })
    expect(store.inboxCount).toBe(0)
  } finally {
    wrapper.unmount()
  }
})
