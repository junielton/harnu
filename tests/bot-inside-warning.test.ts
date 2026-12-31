// @vitest-environment jsdom
// The operator can remove a worktree a bot needs, but only after the dialog named the bot and said that
// its notes go too. The same lines show in all three dialogs that remove one.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import BotInsideWarning from '../src/renderer/src/components/BotInsideWarning.vue'
import CleanupBulkConfirmDialog from '../src/renderer/src/components/CleanupBulkConfirmDialog.vue'
import CleanupGuidedDialog from '../src/renderer/src/components/CleanupGuidedDialog.vue'
import RemoveWorktreeDialog from '../src/renderer/src/components/RemoveWorktreeDialog.vue'
import { i18n } from '../src/renderer/src/i18n'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { DialogRow } from '../src/renderer/src/lib/gc-model'

const global = { plugins: [i18n] }
let w: VueWrapper | null = null
const text = (id: string): string =>
  document.body.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ??
  ''

afterEach(() => {
  w?.unmount()
  w = null
  document.body.innerHTML = ''
  i18n.global.locale.value = 'en'
})

const ada = { name: 'Ada', notes: true }
const show = (props: InstanceType<typeof BotInsideWarning>['$props']): void => {
  w = mount(BotInsideWarning, { props, global, attachTo: document.body })
}

describe('the lines', () => {
  it('name the bot that lives there, say its notes go too, and point at Remove bot', () => {
    show({ bots: [ada] })
    expect(text('bot-home')).toMatch(/Ada lives here.*notes.*Remove bot/)
    expect(text('bot-routine')).toBe('')
  })

  it('name each bot once over several rows, and tell a routine from a home', () => {
    show({ bots: [ada, ada, { name: 'Cy', notes: true }, { name: 'Bo', notes: false }] })
    expect(text('bot-home')).toContain('Ada, Cy live here')
    expect(text('bot-routine')).toMatch(/routine.*Bo/i)
  })

  it('say when the list could not be read, and nothing at all without a bot', () => {
    show({ bots: [], unread: true })
    expect(text('bots-unread')).toContain('could not read')
    w!.unmount()
    show({ bots: [] })
    expect(document.body.textContent?.trim()).toBe('')
  })

  it('say it is for good where the folder does not go to the trash', () => {
    show({ bots: [ada], forGood: true })
    expect(text('bot-home')).toContain('deleted')
    expect(text('bot-home')).not.toContain('OS trash with')
  })

  it('are in Portuguese too, with the name in them', () => {
    show({ bots: [ada] })
    const english = text('bot-home')
    w!.unmount()
    i18n.global.locale.value = 'pt-BR'
    show({ bots: [ada] })
    expect(text('bot-home')).toContain('Ada')
    expect(text('bot-home')).not.toBe(english)
  })
})

describe('the dialogs', () => {
  it('the remove confirm shows them', () => {
    const row = {
      id: 'a',
      kind: 'worktree',
      repo: 'www',
      name: 'x',
      branch: 'feat/x',
      bytes: 1,
      chips: [],
      stackCount: 0,
      reasonCode: 'bot-home',
      reasonDetail: null,
      project: null,
      risk: true,
      detachedAt: null,
      untracked: [],
      bots: [ada]
    } as DialogRow
    w = mount(CleanupBulkConfirmDialog, {
      props: { rows: [row], mode: 'review' },
      global,
      attachTo: document.body
    })
    expect(text('bulk-warning')).toContain('Ada lives here')
    expect(text('bulk-reason')).toBe(i18n.global.t('cleanup.gc.reason.botHome'))
  })

  it('the guided one does, where another reason is the first', () => {
    w = mount(CleanupGuidedDialog, {
      props: {
        action: 'unlock-remove',
        rows: [{ id: 'a', title: 'www › x', bots: [ada] }],
        guidance: null
      },
      global,
      attachTo: document.body
    })
    expect(text('guided-bots')).toContain('Ada lives here')
  })

  const openRemove = async (worktreeBots: () => Promise<unknown>): Promise<HTMLButtonElement> => {
    setActivePinia(createPinia())
    window.api = { worktreeBots } as unknown as typeof window.api
    w = mount(RemoveWorktreeDialog, { global, attachTo: document.body })
    useUiStore().openRemoveWorktree('/ws/wt/x', 'feat/x')
    await flushPromises()
    return document.body.querySelector<HTMLButtonElement>(
      '[data-testid="remove-worktree-confirm"]'
    )!
  }

  it('the sidebar’s Remove worktree asks, and a click before the answer removes nothing', async () => {
    let answer: (v: unknown) => void = () => {}
    const asked = vi.fn(() => new Promise((r) => (answer = r)))
    const confirm = await openRemove(asked)
    const worktreeRemove = vi.fn(async () => ({ alreadyGone: true }))
    Object.assign(window.api, { worktreeRemove })
    expect(asked).toHaveBeenCalledWith('/ws/wt/x')
    confirm.click()
    answer({ bots: [ada], unread: false })
    await flushPromises()
    expect(text('bot-home')).toMatch(/Ada lives here.*deleted/)
    expect(worktreeRemove).not.toHaveBeenCalled()
    confirm.click()
    await flushPromises()
    expect(worktreeRemove).toHaveBeenCalledOnce()
  })

  it('and says so when it cannot tell', async () => {
    await openRemove(() => Promise.reject(new Error('x')))
    expect(text('bots-unread')).toContain('could not read')
  })
})
