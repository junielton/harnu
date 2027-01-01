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

const ada = { id: 'b1', name: 'Ada', notes: true }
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
    show({
      bots: [
        ada,
        ada,
        { id: 'b2', name: 'Cy', notes: true },
        { id: 'b3', name: 'Bo', notes: false }
      ]
    })
    expect(text('bot-home')).toContain('Ada, Cy live here')
    expect(text('bot-routine')).toMatch(/routine.*Bo/i)
  })

  it('do not show two bots of one name as one', () => {
    show({ bots: [ada, { ...ada, id: 'b9' }] })
    expect(text('bot-home')).toContain('Ada, Ada live here')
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

  it.each([
    ['en', false, /Copy .*notes.* first.*Remove bot/],
    ['en', true, /Copy .*first.*Remove bot/],
    ['pt-BR', false, /Copie .*notas.* antes.*Remover bot/],
    ['pt-BR', true, /Copie .*antes.*Remover bot/]
  ] as const)(
    'say to copy the notes before Remove bot, for one and for more: %s, for good %s',
    (locale, forGood, copy) => {
      i18n.global.locale.value = locale
      for (const bots of [[ada], [ada, { ...ada, id: 'b2', name: 'Cy' }]]) {
        show({ bots, forGood })
        expect(text('bot-home')).toMatch(copy)
        w!.unmount()
      }
    }
  )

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

  /** Opens it, then clicks Remove `clicks` times; `answers[i]` is what the list says at look i. */
  const removeAfter = async (
    answers: unknown[],
    clicks: number
  ): Promise<ReturnType<typeof vi.fn>> => {
    let at = 0
    const look = vi.fn(async () => answers[Math.min(at++, answers.length - 1)])
    const confirm = await openRemove(look)
    const worktreeRemove = vi.fn(async () => ({ alreadyGone: true }))
    Object.assign(window.api, { worktreeRemove })
    for (let i = 0; i < clicks; i++) {
      confirm.click()
      await flushPromises()
    }
    expect(look).toHaveBeenCalledWith('/ws/wt/x')
    return worktreeRemove
  }
  const none = { bots: [], unread: false }
  const home = { bots: [ada], unread: false }

  it('the sidebar’s Remove worktree warns when it opens, and one click then removes', async () => {
    expect(await removeAfter([home], 0)).not.toHaveBeenCalled()
    expect(text('bot-home')).toMatch(/Ada lives here.*deleted/)
    w!.unmount()
    expect(await removeAfter([home], 1)).toHaveBeenCalledOnce()
    w!.unmount()
    expect(await removeAfter([none], 1)).toHaveBeenCalledOnce()
  })

  it.each([
    ['a bot made since', none, home],
    ['another bot of the same name', home, { bots: [ada, { ...ada, id: 'b9' }], unread: false }],
    ['a home where a routine was named', { bots: [{ ...ada, notes: false }], unread: false }, home],
    ['a list that no longer reads', none, { bots: [], unread: true }]
  ])(
    'asks again on the click: %s is read first, and needs a second click',
    async (_n, was, now) => {
      expect(await removeAfter([was, now], 1)).not.toHaveBeenCalled()
      w!.unmount()
      expect(await removeAfter([was, now], 2)).toHaveBeenCalledOnce()
    }
  )

  it('a click before the first answer removes nothing when there is a warning to read', async () => {
    const answers: ((v: unknown) => void)[] = []
    const confirm = await openRemove(() => new Promise((r) => answers.push(r)))
    const worktreeRemove = vi.fn(async () => ({ alreadyGone: true }))
    Object.assign(window.api, { worktreeRemove })
    confirm.click()
    answers[1]!(home)
    await flushPromises()
    // The older answer comes last and does not take the warning away.
    answers[0]!(none)
    await flushPromises()
    expect(text('bot-home')).toMatch(/Ada lives here.*deleted/)
    expect(worktreeRemove).not.toHaveBeenCalled()
  })

  it('and says so when it cannot tell', async () => {
    await openRemove(() => Promise.reject(new Error('x')))
    expect(text('bots-unread')).toContain('could not read')
  })
})
