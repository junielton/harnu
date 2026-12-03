// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import YourMovePane from '../../src/renderer/src/components/YourMovePane.vue'
import { useSessionsStore } from '../../src/renderer/src/stores/sessions'

let wrapper: VueWrapper | null = null
let setPrefs: ReturnType<typeof vi.fn>
let inspectNow: ReturnType<typeof vi.fn>
let prefsNow: Record<string, unknown>
let pageCall: ReturnType<typeof vi.fn>
let listCall: ReturnType<typeof vi.fn>
let freshPreview: ReturnType<typeof vi.fn>
let startFresh: ReturnType<typeof vi.fn>
let preview = { close: 12, sessions: 4, keep: 3 }
let startMode = 'off'

const card = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  sessionId: 's1',
  folder: '/org/proj/www',
  kind: 'decide',
  ask: 'Pick A or B',
  source: 'judge',
  lane: 'observe',
  openedAt: 1_000,
  updatedAt: 1_000,
  answerable: false,
  optionDeliverable: [],
  ...over
})

async function mountPane(cards: unknown[] = []): Promise<VueWrapper> {
  prefsNow = { mode: startMode, disabledFolders: [], firstRunNoticeSeen: false, midTurnLive: false }
  setPrefs = vi.fn(async (patch: Record<string, unknown>) => {
    prefsNow = { ...prefsNow, ...patch }
    return prefsNow
  })
  inspectNow = vi.fn(async () => ({ outcome: 'judged' }))
  // Main answers a page at a time; the pane must never ask for the whole list.
  pageCall = vi.fn(async ({ offset }: { offset: number }) => ({
    total: cards.length,
    cards: cards.slice(offset, offset + 25)
  }))
  listCall = vi.fn(async () => cards)
  freshPreview = vi.fn(async () => preview)
  startFresh = vi.fn(async () => ({
    ok: true,
    closed: preview.close,
    keep: preview.keep,
    since: Date.parse('2026-12-02T14:32:00Z')
  }))
  ;(window as unknown as { api: unknown }).api = {
    yourMovePrefsGet: vi.fn(async () => prefsNow),
    yourMoveSetPrefs: setPrefs,
    yourMoveList: listCall,
    yourMovePage: pageCall,
    yourMoveInspectNow: inspectNow,
    yourMoveFreshPreview: freshPreview,
    yourMoveStartFresh: startFresh,
    onYourMoveChanged: vi.fn(() => () => undefined)
  }
  wrapper = mount(YourMovePane, { attachTo: document.body, global: { plugins: [i18n] } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  setActivePinia(createPinia())
  preview = { close: 12, sessions: 4, keep: 3 }
  startMode = 'off'
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  i18n.global.locale.value = 'en'
})

describe('YourMovePane', () => {
  it('renders Off, Observe and Live and calls yourMoveSetPrefs on change', async () => {
    const w = await mountPane()
    const radios = w.findAll('[role="radio"]')
    expect(radios.map((r) => r.text())).toEqual(['Off', 'Observe', 'Live'])
    // U1 ships with the default Off
    expect(radios.map((r) => r.attributes('aria-checked'))).toEqual(['true', 'false', 'false'])
    await radios[1].trigger('click')
    await flushPromises()
    expect(setPrefs).toHaveBeenCalledWith({ mode: 'observe' })
    expect(w.findAll('[role="radio"]')[1].attributes('aria-checked')).toBe('true')
  })

  it('lists stored cards as text; markup in ask is shown literally', async () => {
    const ask = '<img src=x onerror="boom()"> Merge **now**'
    const w = await mountPane([
      card({ ask }),
      card({ id: 'c2', ask: 'Closed one', closedAt: 5, closedBy: 'not-for-me' })
    ])
    expect(w.text()).toContain(ask)
    expect(w.find('img').exists()).toBe(false)
    expect(w.text()).toContain('Closed one')
    expect(w.findAll('[data-testid="your-move-card"]')).toHaveLength(2)
  })

  it('BUG-277 AC-6: renders one page of 25 out of 7,000 cards and never asks for the whole list', async () => {
    const many = Array.from({ length: 7_000 }, (_, i) =>
      card({ id: `c${i}`, ask: `Card ${i}`, openedAt: 10_000 - i })
    )
    const w = await mountPane(many)
    expect(w.findAll('[data-testid="your-move-card"]')).toHaveLength(25)
    expect(w.get('[data-testid="your-move-range"]').text()).toBe('1–25 of 7000')
    expect(w.text()).toContain('Stored cards · 7000')
    expect(listCall).not.toHaveBeenCalled()
    expect(pageCall).toHaveBeenCalledWith({ offset: 0 })
  })

  it('BUG-277 AC-6: Next and Previous move one page at a time, loaded on demand', async () => {
    const many = Array.from({ length: 60 }, (_, i) => card({ id: `c${i}`, ask: `Card ${i}` }))
    const w = await mountPane(many)
    expect(w.get('[data-testid="your-move-prev"]').attributes('disabled')).toBeDefined()
    await w.get('[data-testid="your-move-next"]').trigger('click')
    await flushPromises()
    expect(pageCall).toHaveBeenLastCalledWith({ offset: 25 })
    expect(w.findAll('[data-testid="your-move-card"]')[0].text()).toContain('Card 25')
    expect(w.get('[data-testid="your-move-range"]').text()).toBe('26–50 of 60')
    await w.get('[data-testid="your-move-next"]').trigger('click')
    await flushPromises()
    expect(w.findAll('[data-testid="your-move-card"]')).toHaveLength(10)
    expect(w.get('[data-testid="your-move-next"]').attributes('disabled')).toBeDefined()
    await w.get('[data-testid="your-move-prev"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="your-move-range"]').text()).toBe('26–50 of 60')
  })

  it('a single page shows no pager', async () => {
    const w = await mountPane([card()])
    expect(w.find('[data-testid="your-move-pager"]').exists()).toBe(false)
  })

  it('shows an empty state when nothing is stored', async () => {
    const w = await mountPane([])
    expect(w.find('[data-testid="your-move-empty"]').exists()).toBe(true)
  })

  it('Inspect now calls yourMoveInspectNow with the selected session', async () => {
    const w = await mountPane()
    const sessions = useSessionsStore()
    sessions.folders = [
      {
        path: '/org/proj/www',
        alias: 'www',
        sessions: [{ sessionId: 's1', projectPath: '/org/proj/www' }]
      }
    ] as unknown as typeof sessions.folders
    sessions.selectedId = 's1'
    await flushPromises()
    await w.get('[data-testid="your-move-inspect"]').trigger('click')
    await flushPromises()
    expect(inspectNow).toHaveBeenCalledWith({ sessionId: 's1', folder: '/org/proj/www' })
  })

  it('Inspect now is disabled with no session selected', async () => {
    const w = await mountPane()
    expect(w.get('[data-testid="your-move-inspect"]').attributes('disabled')).toBeDefined()
  })
})

describe('start fresh', () => {
  const row = (w: VueWrapper) => w.get('[data-testid="your-move-fresh-row"]')
  const first = (w: VueWrapper) => row(w).element.firstElementChild as HTMLButtonElement

  it('states how many cards it will close before the click and again on the confirm button', async () => {
    startMode = 'live'
    const w = await mountPane()
    expect(row(w).text()).toContain('Start fresh from now')
    expect(row(w).text()).toContain('12 cards would close')
    await w.get('[data-testid="your-move-fresh"]').trigger('click')
    expect(w.get('[data-testid="your-move-fresh-confirm"]').text()).toBe('Close 12 cards')
    expect(row(w).text()).toContain('from 4 sessions')
    expect(startFresh).not.toHaveBeenCalled()
  })

  it('the hint under it reserves two lines, so the row below does not move (delta 1)', async () => {
    startMode = 'live'
    const w = await mountPane()
    const hint = row(w).element.nextElementSibling as HTMLElement
    expect(hint.textContent).toContain('Closes every card filed before now')
    expect(hint.style.minHeight).toBe('33px')
  })

  it('says one card in the singular', async () => {
    startMode = 'live'
    preview = { close: 1, sessions: 1, keep: 0 }
    const w = await mountPane()
    expect(row(w).text()).toContain('1 card would close')
    await w.get('[data-testid="your-move-fresh"]').trigger('click')
    expect(w.get('[data-testid="your-move-fresh-confirm"]').text()).toBe('Close 1 card')
  })

  it('puts Cancel where the first button was, at least as wide, so a double click closes nothing', async () => {
    startMode = 'live'
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(137)
    try {
      const w = await mountPane()
      const before = first(w)
      expect(before.dataset.testid).toBe('your-move-fresh')
      before.click()
      await flushPromises()
      const after = first(w)
      expect(after.dataset.testid).toBe('your-move-fresh-cancel')
      expect(after.style.minWidth).toBe('137px')
      // the second click of a double click lands on the same spot
      after.click()
      await flushPromises()
      expect(startFresh).not.toHaveBeenCalled()
      expect(first(w).dataset.testid).toBe('your-move-fresh')
    } finally {
      width.mockRestore()
    }
  })

  it('Esc cancels only the confirm: the pane owns it while confirming, and the event goes no further', async () => {
    startMode = 'live'
    const w = await mountPane()
    const { DEFAULT_ESC_IGNORE } = await import('../../src/renderer/src/composables/useDialogStack')
    const root = w.element as HTMLElement
    expect(root.closest(DEFAULT_ESC_IGNORE)).toBeNull()
    await w.get('[data-testid="your-move-fresh"]').trigger('click')
    const cancel = w.get('[data-testid="your-move-fresh-cancel"]').element as HTMLElement
    // the Settings dialog leaves an Esc from inside a [data-esc-owner] to its owner
    expect(cancel.closest(DEFAULT_ESC_IGNORE)).not.toBeNull()
    const reached = vi.fn()
    document.addEventListener('keydown', reached)
    try {
      cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flushPromises()
      expect(reached).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', reached)
    }
    expect(w.find('[data-testid="your-move-fresh-confirm"]').exists()).toBe(false)
    expect(root.closest(DEFAULT_ESC_IGNORE)).toBeNull()
    // at rest, Esc is the dialog's again: the pane lets it through
    const again = vi.fn()
    document.addEventListener('keydown', again)
    try {
      w.get('[data-testid="your-move-fresh"]').element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
      expect(again).toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', again)
    }
    expect(startFresh).not.toHaveBeenCalled()
  })

  it('the confirm closes the cards once and says what is left', async () => {
    startMode = 'observe'
    const w = await mountPane()
    await w.get('[data-testid="your-move-fresh"]').trigger('click')
    await w.get('[data-testid="your-move-fresh-confirm"]').trigger('click')
    await flushPromises()
    expect(startFresh).toHaveBeenCalledTimes(1)
    expect(row(w).text()).toContain('Closed 12 cards. 3 still open.')
    expect(pageCall.mock.calls.length).toBeGreaterThan(1)
  })

  it('is disabled in mode Off', async () => {
    startMode = 'off'
    const w = await mountPane()
    expect(w.get('[data-testid="your-move-fresh"]').attributes('disabled')).toBeDefined()
    w.unmount()
    startMode = 'live'
    const live = await mountPane()
    expect(live.get('[data-testid="your-move-fresh"]').attributes('disabled')).toBeUndefined()
  })
})

describe('fresh-start reason', () => {
  const closedFresh = () =>
    card({ id: 'c9', ask: 'Old ask', closedAt: 9_000, closedBy: 'fresh-start' })

  it('shows a readable reason in English', async () => {
    const w = await mountPane([closedFresh()])
    expect(w.get('[data-testid="your-move-card"]').text()).toContain('closed · started fresh')
  })

  it('shows a readable reason in pt-BR', async () => {
    i18n.global.locale.value = 'pt-BR'
    const w = await mountPane([closedFresh()])
    const text = w.get('[data-testid="your-move-card"]').text()
    expect(text).toContain('recomeçado do zero')
    expect(text).not.toContain('yourMove.closedBy')
  })

  it('stays in the list for 7 days, then goes', async () => {
    const { pruneClosed } = await import('../../src/main/your-move/core')
    const DAY = 86_400_000
    const s = {
      version: 1 as const,
      cards: [{ ...closedFresh(), closedAt: 0 } as never],
      cursors: {}
    }
    expect(pruneClosed(s, 7 * DAY).cards).toHaveLength(1)
    expect(pruneClosed(s, 7 * DAY + 1).cards).toHaveLength(0)
  })
})
