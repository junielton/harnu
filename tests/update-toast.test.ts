// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import App from '../src/renderer/src/App.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useNotificationsStore } from '../src/renderer/src/stores/notifications'
import { i18n } from '../src/renderer/src/i18n'

/**
 * The updater announces the same version every hour. Driven through App.vue's real subscriptions and
 * the real ToastStack (design.md §6 Toast, "One notice, one card" and "Buttons only").
 */

type Emit = (payload: unknown) => void
let emit: { downloaded: Emit; manual: Emit; error: Emit }
const install = vi.fn<() => Promise<boolean>>()
const openExternal = vi.fn<(url: string) => Promise<void>>()

function mockApi(): void {
  const off = (): (() => void) => () => {}
  const on = (): (() => () => void) => () => off()
  const capture = (key: keyof typeof emit): ((cb: Emit) => () => void) => {
    return (cb) => {
      emit[key] = cb
      return off()
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(window as any).api = {
    setAttentionBadge: vi.fn(),
    onUpdateDownloaded: capture('downloaded'),
    onUpdateError: capture('error'),
    onUpdateManualAvailable: capture('manual'),
    onQuitGuardLabelsRequest: on(),
    onClaudeChangelogActivate: on(),
    onClaudeChangelogUpdated: on(),
    onClaudeChangelogNewVersion: on(),
    claudeChangelogGet: vi
      .fn()
      .mockResolvedValue({ releases: [], lastReadVersion: '', lastFetchedAt: 0 }),
    claudeChangelogMarkRead: vi.fn(),
    claudeChangelogRefresh: vi.fn(),
    claudeChangelogOpenExternal: vi.fn(),
    shellOpenExternal: openExternal,
    updaterInstallAndRestart: install,
    onShortcut: on(),
    helpersGet: vi.fn().mockResolvedValue(null),
    tabLayoutsGet: vi.fn().mockResolvedValue(null),
    tabLayoutsSet: vi.fn()
  }
}

const STUBS = Object.fromEntries(
  [
    'Sidebar',
    'Topbar',
    'StatusFooter',
    'EmptyState',
    'FolderView',
    'CloudSessionPanel',
    'Onboarding',
    'TakeoverHost',
    'HelperStack',
    'TerminalPane',
    'SessionPreview',
    'FolderPreview',
    'SessionMenu',
    'FolderMenu',
    'SidebarHiddenPopover',
    'AddFolderDialog',
    'SettingsDialog',
    'ClaudeBootDialog',
    'NewSessionDialog',
    'RemoveWorktreeDialog',
    'NewWorktreeDialog',
    'NewFolderDialog',
    'OpenSubfolderDialog',
    'RenameFolderDialog',
    'RenameRepoDialog',
    'MemoryLocationDialog',
    'CommandPalette',
    'McpConfirmOverlay'
  ].map((name) => [name, true])
)

let wrapper: VueWrapper

async function boot(): Promise<void> {
  wrapper = mount(App, {
    attachTo: document.body,
    global: { plugins: [i18n], stubs: { ...STUBS, TransitionGroup: false } }
  })
  await flushPromises()
}

/** The toasts on screen; a dismissed one stays `aria-hidden` while it fades. */
const cards = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[role="region"][aria-live] > *')].filter(
    (el) => el.getAttribute('aria-hidden') !== 'true'
  )
const button = (card: HTMLElement, name: string): DOMWrapper<HTMLButtonElement> => {
  const found = [...card.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name
  )
  if (!found) throw new Error(`no "${name}" button`)
  return new DOMWrapper(found)
}
const ready = async (version: string): Promise<void> => {
  emit.downloaded({ version })
  await nextTick()
}

describe('update toasts', () => {
  beforeEach(async () => {
    localStorage.clear()
    setActivePinia(createPinia())
    emit = { downloaded: () => {}, manual: () => {}, error: () => {} }
    install.mockReset().mockResolvedValue(false)
    openExternal.mockReset().mockResolvedValue(undefined)
    mockApi()
    await boot()
  })
  afterEach(() => {
    wrapper.unmount()
    document.body.innerHTML = ''
  })

  it('AC-1: the same version announced 3 times is one toast and one Activity row', async () => {
    await ready('0.4.0')
    await ready('0.4.0')
    await ready('0.4.0')
    expect(cards()).toHaveLength(1)
    expect(useNotificationsStore().list).toHaveLength(1)
  })

  it('AC-2: a newer version replaces the text in the same card', async () => {
    await ready('0.4.0')
    const card = cards()[0]
    await ready('0.4.1')
    expect(cards()).toEqual([card])
    expect(card.textContent).toContain('0.4.1')
    expect(card.textContent).not.toContain('0.4.0')
    expect(useNotificationsStore().list).toHaveLength(2)
  })

  it('AC-3: Restart now then Cancel keeps the same card, still working', async () => {
    await ready('0.4.0')
    const card = cards()[0]
    await button(card, 'Restart now').trigger('click')
    await flushPromises()
    expect(cards()).toEqual([card])

    install.mockResolvedValue(true)
    await button(card, 'Restart now').trigger('click')
    await flushPromises()
    expect(install).toHaveBeenCalledTimes(2)
    expect(cards()).toHaveLength(0)
    expect(useUiStore().toasts).toHaveLength(0)
    expect(useNotificationsStore().list).toHaveLength(1)
  })

  it('AC-4: the card body does nothing on click, Enter or Space', async () => {
    await ready('0.4.0')
    const card = new DOMWrapper(cards()[0])
    await card.trigger('click')
    await card.trigger('keydown', { key: 'Enter' })
    await card.trigger('keydown', { key: ' ' })
    await flushPromises()
    expect(install).not.toHaveBeenCalled()
    expect(card.attributes('role')).toBe('status')
    expect(card.attributes('tabindex')).toBeUndefined()
    expect(card.attributes('aria-label')).toBeUndefined()
    expect(card.classes()).not.toContain('cursor-pointer')
  })

  it('AC-4: Restart now calls the action once', async () => {
    await ready('0.4.0')
    await button(cards()[0], 'Restart now').trigger('click')
    await flushPromises()
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('AC-4: the X only dismisses, and has a tooltip', async () => {
    await ready('0.4.0')
    const dismiss = button(cards()[0], 'Dismiss')
    expect(dismiss.attributes('title')).toBe('Dismiss')
    await dismiss.trigger('click')
    await flushPromises()
    expect(install).not.toHaveBeenCalled()
    expect(cards()).toHaveLength(0)
  })

  it('AC-7: the manual "Update available" toast is keyed and still fires from a card click', async () => {
    const announce = async (version: string): Promise<void> => {
      emit.manual({ version, releaseUrl: `https://example.test/${version}` })
      await nextTick()
    }
    await announce('0.4.0')
    await announce('0.4.0')
    await announce('0.4.1')
    expect(cards()).toHaveLength(1)
    expect(useNotificationsStore().list).toHaveLength(2)
    expect(cards()[0].getAttribute('role')).toBe('button')
    await new DOMWrapper(cards()[0]).trigger('click')
    await flushPromises()
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://example.test/0.4.1')
    expect(cards()).toHaveLength(0)
  })

  it('a repeated "Update failed" is one toast', async () => {
    const fail = { message: 'boom', version: '0.4.0', releaseUrl: 'https://example.test/0.4.0' }
    emit.error(fail)
    emit.error(fail)
    await nextTick()
    expect(cards()).toHaveLength(1)
    expect(useNotificationsStore().list).toHaveLength(1)
  })

  it('a later error with no download page does not take the download button away', async () => {
    emit.error({ message: 'boom', version: '0.4.0', releaseUrl: 'https://example.test/0.4.0' })
    emit.error({ message: 'offline' })
    emit.error({ message: 'still offline' })
    await nextTick()
    expect(cards()).toHaveLength(2)
    expect(button(cards()[0], 'Download update').exists()).toBe(true)
    expect(cards()[1].textContent).toContain('still offline')
  })
})
