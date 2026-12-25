// @vitest-environment jsdom
/**
 * Automations P4 S-4 — the renderer store of the Automations takeover, and what opening it does
 * (AC-11): the search filters 80 ms after the last key over name, project and prompt; no hits
 * shows the dashed line and Clear; Esc clears the text first, then closes; an empty store shows
 * the one first-use card with no search and no caption; opening reads no run file (R-13).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { SEARCH_DEBOUNCE_MS, useAutomationsStore } from '../../src/renderer/src/stores/automations'
import { useUiStore } from '../../src/renderer/src/stores/ui'
import { filterAutomations } from '../../src/renderer/src/lib/automations-view'
import type { AutomationView, NeedsRow } from '../../src/preload'
import { openAutomationsStore, type AutomationsState } from '../../src/main/automations/store'
import type { Bot, BotProposal } from '../../src/main/automations/types'
import { mkRealTmp } from '../helpers/tmp'

function auto(over: Partial<AutomationView> & { id: string }): AutomationView {
  const folders = over.folders ?? ['/work/api-gateway']
  return {
    name: over.id,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'Check the build.' },
    folders,
    mode: 'observe',
    model: 'sonnet',
    effort: 'high',
    timeoutSeconds: 1200,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'failure',
    perFolder: Object.fromEntries(folders.map((f) => [f, { failureStreak: 0, seenKeys: [] }])),
    projects: folders.map((folder) => ({ folder, running: false, usefulThisWeek: 0 })),
    days: Array.from({ length: 14 }, (_, i) => ({
      date: `2026-11-${String(26 + i).padStart(2, '0')}`,
      useful: 0,
      nothing: 0,
      failed: 0,
      skipped: 0,
      unknown: 0
    })),
    usefulThisWeek: 0,
    ...over
  } as AutomationView
}

const LIST = [
  auto({ id: 'pr', name: 'PR review', folders: ['/work/api-gateway'] }),
  auto({
    id: 'deps',
    name: 'Dependency check',
    folders: ['/work/portal'],
    do: { kind: 'prompt', prompt: 'Look for outdated packages.' }
  }),
  auto({
    id: 'notes',
    name: 'Daily notes',
    folders: ['/work/example-web'],
    do: { kind: 'prompt', prompt: 'Summarise what merged yesterday.' }
  })
]

function stubApi(items: AutomationView[], needs: NeedsRow[] = []) {
  const api = {
    automationsList: vi.fn(async () => ({ items })),
    automationsNeeds: vi.fn(async () => needs),
    automationsRuns: vi.fn(async () => []),
    automationsProjectRuns: vi.fn(async () => []),
    onAutomationsChanged: vi.fn(() => () => {}),
    onAutomationsNeedsChanged: vi.fn(() => () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target: Record<string, unknown>, key: string) {
      return key in target ? target[key] : () => () => {}
    }
  })
  return api
}

const mounted: VueWrapper[] = []

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await flushPromises()
}

/** Mount the takeover over what `stubApi` answers. */
async function open(): Promise<VueWrapper> {
  const w = mount(AutomationsView, { global: { plugins: [i18n] }, attachTo: document.body })
  mounted.push(w)
  await settle()
  return w
}

const actions = (): DOMWrapper<Element> =>
  new DOMWrapper(document.body).get('#takeover-shell-actions')
const name = (f: string): string => f.split('/').pop() ?? f

beforeEach(() => {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  localStorage.clear()
  setActivePinia(createPinia())
})

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
  vi.useRealTimers()
})

describe('search and open', () => {
  it('filters 80 ms after the last key', () => {
    vi.useFakeTimers()
    stubApi(LIST)
    const store = useAutomationsStore()
    expect(SEARCH_DEBOUNCE_MS).toBe(80)
    store.setQuery('d')
    vi.advanceTimersByTime(60)
    store.setQuery('de')
    vi.advanceTimersByTime(79)
    // The second key restarted the wait.
    expect(store.appliedQuery).toBe('')
    vi.advanceTimersByTime(1)
    expect(store.appliedQuery).toBe('de')
    expect(store.query).toBe('de')
  })

  it('matches the name, a project and the prompt', () => {
    const ids = (q: string) => filterAutomations(LIST, q, name).map((a) => a.id)
    expect(ids('dependency')).toEqual(['deps'])
    expect(ids('API-GATEWAY')).toEqual(['pr'])
    expect(ids('merged yesterday')).toEqual(['notes'])
    expect(ids('')).toEqual(['pr', 'deps', 'notes'])
    expect(ids('nothing like it')).toEqual([])
  })

  it('shows only the automations with hits, after the wait', async () => {
    stubApi(LIST)
    const w = await open()
    vi.useFakeTimers()
    const input = actions().get('[data-dsqa-part=find] input')
    ;(input.element as HTMLInputElement).value = 'portal'
    await input.trigger('input')
    await w.vm.$nextTick()
    expect(w.findAll('[data-dsqa-part=automation-row]')).toHaveLength(3)
    vi.advanceTimersByTime(80)
    await w.vm.$nextTick()
    const rows = w.findAll('[data-dsqa-part=automation-row]')
    expect(rows.map((r) => r.attributes('data-automation-id'))).toEqual(['deps'])
  })

  it('with no hits shows the dashed line and Clear', async () => {
    stubApi(LIST)
    const w = await open()
    vi.useFakeTimers()
    const input = actions().get('[data-dsqa-part=find] input')
    ;(input.element as HTMLInputElement).value = 'zebra'
    await input.trigger('input')
    vi.advanceTimersByTime(80)
    await w.vm.$nextTick()
    const none = w.get('[data-dsqa-part=no-hits]')
    expect(none.classes()).toContain('border-dashed')
    expect(none.text()).toContain('Nothing matches “zebra”.')
    expect(w.findAll('[data-dsqa-part=automation-row]')).toHaveLength(0)
    await none.get('[data-action=clear-search]').trigger('click')
    await w.vm.$nextTick()
    expect(useAutomationsStore().query).toBe('')
    expect(w.findAll('[data-dsqa-part=automation-row]')).toHaveLength(3)
  })

  it('Esc clears the text first, then closes the takeover', async () => {
    stubApi(LIST)
    const ui = useUiStore()
    ui.openScheduler()
    await open()
    const store = useAutomationsStore()
    const input = actions().get('[data-dsqa-part=find] input')
    ;(input.element as HTMLInputElement).value = 'review'
    await input.trigger('input')
    expect(store.query).toBe('review')
    await input.trigger('keydown', { key: 'Escape' })
    expect(store.query).toBe('')
    expect(ui.activeView?.id).toBe('scheduler')
    await input.trigger('keydown', { key: 'Escape' })
    expect(ui.activeView).toBeNull()
  })

  it('Esc outside the field clears a search before anything closes', async () => {
    stubApi(LIST)
    await open()
    const store = useAutomationsStore()
    store.setQuery('review')
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.body.dispatchEvent(esc)
    expect(store.query).toBe('')
    expect(esc.defaultPrevented).toBe(true)
    // With nothing to clear, Esc is left to the takeover's own binding.
    const again = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.body.dispatchEvent(again)
    expect(again.defaultPrevented).toBe(false)
  })

  it('empty: one first-use card, no search, no summary and no caption', async () => {
    stubApi([])
    const w = await open()
    expect(w.findAll('[data-dsqa-part=first-use]')).toHaveLength(1)
    expect(w.findAll('[data-dsqa-part=first-use-card]')).toHaveLength(1)
    expect(w.get('[data-dsqa-part=first-use-card]').text()).toContain('Create an automation')
    expect(actions().find('[data-dsqa-part=find]').exists()).toBe(false)
    expect(actions().find('[data-dsqa-part=header-summary]').exists()).toBe(false)
    expect(w.find('[data-dsqa-part=caption]').exists()).toBe(false)
    expect(w.find('[data-dsqa-part=section]').exists()).toBe(false)
    // New stays: it is the screen's one main action.
    expect(actions().find('[data-dsqa-part=new-button]').exists()).toBe(true)
  })

  it('shows the caption when something exists', async () => {
    stubApi(LIST)
    const w = await open()
    expect(w.get('[data-dsqa-part=caption]').text()).toBe(
      'Runs on the clock and on GitHub, session, mission, card and file events. Nothing runs while Harnu is closed.'
    )
  })

  it('opening reads the list and the rows, never a run file', async () => {
    const api = stubApi(LIST)
    await open()
    expect(api.automationsList).toHaveBeenCalledTimes(1)
    expect(api.automationsNeeds).toHaveBeenCalledTimes(1)
    expect(api.automationsRuns).not.toHaveBeenCalled()
    expect(api.automationsProjectRuns).not.toHaveBeenCalled()
  })

  it('New asks for the dialog, and a row opens its automation', async () => {
    stubApi(LIST)
    const w = await open()
    const store = useAutomationsStore()
    await actions().get('[data-dsqa-part=new-button]').trigger('click')
    await actions().get('[data-new=automation]').trigger('click')
    document.querySelector<HTMLElement>('[data-menu-item=automation]')!.click()
    expect(store.dialog).toEqual({ kind: 'new' })
    await w.get('[data-automation-id=deps]').trigger('click')
    expect(store.nav).toEqual({ view: 'automation', id: 'deps' })
    store.back()
    expect(store.nav).toEqual({ view: 'main' })
  })
})

describe('loading, and closing the takeover (review of #539)', () => {
  it('a push that lands while the list is read is not overwritten by the older answer', async () => {
    const api = stubApi(LIST)
    let push: ((c: { items: AutomationView[]; removed: string[] }) => void) | null = null
    api.onAutomationsChanged.mockImplementation(((cb: typeof push) => {
      push = cb
      return () => {}
    }) as never)
    let answer: (v: { items: AutomationView[] }) => void = () => {}
    api.automationsList.mockImplementationOnce(
      () => new Promise<{ items: AutomationView[] }>((r) => (answer = r))
    )
    const store = useAutomationsStore()
    const loading = store.init()
    await flushPromises()
    const renamed = auto({ id: 'pr', name: 'PR review, renamed' })
    push!({ items: [renamed], removed: [] })
    answer({ items: LIST })
    await loading
    expect(store.items.find((a) => a.id === 'pr')?.name).toBe('PR review, renamed')
    expect(store.loaded).toBe(true)
    store.dispose()
  })

  it('an older read that answers after a newer one is dropped', async () => {
    const api = stubApi(LIST)
    let first: (v: { items: AutomationView[] }) => void = () => {}
    api.automationsList.mockImplementationOnce(
      () => new Promise<{ items: AutomationView[] }>((r) => (first = r))
    )
    const store = useAutomationsStore()
    const older = store.refresh()
    await store.refresh()
    first({ items: [] })
    await older
    expect(store.items.map((a) => a.id)).toEqual(['pr', 'deps', 'notes'])
  })

  it('a failed load says so with Try again, which reads the list again', async () => {
    const api = stubApi(LIST)
    api.automationsList.mockRejectedValueOnce(new Error('main did not answer'))
    const w = await open()
    const store = useAutomationsStore()
    expect(store.loaded).toBe(false)
    const strip = w.get('[data-dsqa-part=load-failed-strip]')
    expect(strip.attributes('role')).toBe('alert')
    expect(strip.text()).toContain('Could not load your automations.')
    expect(strip.text()).toContain('main did not answer')
    await strip.get('[data-action=retry-load]').trigger('click')
    await settle()
    expect(api.automationsList).toHaveBeenCalledTimes(2)
    expect(store.loaded).toBe(true)
    expect(store.loadError).toBeNull()
    expect(w.find('[data-dsqa-part=load-failed-strip]').exists()).toBe(false)
    expect(w.findAll('[data-dsqa-part=automation-row]')).toHaveLength(3)
  })

  it('closing inside the search wait keeps the text and the filter together', async () => {
    stubApi(LIST)
    const w = await open()
    vi.useFakeTimers()
    const store = useAutomationsStore()
    store.setQuery('portal')
    w.unmount()
    mounted.splice(mounted.indexOf(w), 1)
    expect(store.query).toBe('portal')
    expect(store.appliedQuery).toBe('portal')
  })

  it('closing the takeover closes its dialog', async () => {
    stubApi(LIST)
    const w = await open()
    const store = useAutomationsStore()
    store.openNew()
    expect(store.dialog).toEqual({ kind: 'new' })
    w.unmount()
    mounted.splice(mounted.indexOf(w), 1)
    expect(store.dialog).toBeNull()
  })
})

/** Automations P8 S-2 (AC-6): the file behind that store, `<userData>/automations.json`. */
describe('keeps bots', () => {
  const bot: Bot = {
    id: 'b-1',
    name: 'Ada',
    home: 'general',
    folder: path.join(homedir(), 'Harnu', 'bots', 'ada'),
    slug: 'ada',
    connectors: []
  }
  const proposal: BotProposal = {
    id: 'p-1',
    botId: 'b-1',
    file: 'later.json',
    title: 'Later',
    reason: 'You were asleep',
    change: { target: 'routine', routineId: 'r-1', set: { at: ['09:00'] } },
    targetHash: 'abc',
    state: 'open',
    readAt: 1
  }
  let file = ''
  const { projects: _p, days: _d, usefulThisWeek: _u, ...one } = auto({ id: 'a-1' })
  void [_p, _d, _u]
  const onDisk = async (): Promise<Record<string, unknown>> =>
    JSON.parse(await fs.readFile(file, 'utf8'))
  const change = async (f: (s: AutomationsState) => AutomationsState): Promise<void> => {
    const store = await openAutomationsStore(file)
    await store.transact((s) => ({ next: f(s), result: null }))
  }

  beforeEach(() => {
    file = path.join(mkRealTmp('harnu-bots-store-'), 'automations.json')
  })

  it('a store without bots loads and saves as before, in version 1', async () => {
    await fs.writeFile(file, JSON.stringify({ version: 1, automations: [one] }))
    const store = await openAutomationsStore(file)
    expect(store.readOnly).toBeUndefined()
    expect(store.state().bots).toBeUndefined()
    await change((s) => ({ ...s, automations: [{ ...one, name: 'x' }] }))
    const doc = await onDisk()
    expect(doc.version).toBe(1)
    expect(Object.keys(doc)).toEqual(['version', 'automations'])
  })

  it('keeps a suggestion it cannot read as it was, and does not show it', async () => {
    const odd = [
      { ...proposal, id: 'p-2', state: 'later' },
      { ...proposal, id: 'p-3', change: { ...proposal.change, set: { mode: 'act' } } },
      { ...proposal, id: 'p-4', readAt: 'now' },
      { ...proposal, id: 'p-5', state: 'refused' },
      { from: 'a newer Harnu', nested: { a: [1, null] } },
      'text',
      null
    ]
    const doc = { version: 2, automations: [one], bots: [bot], botProposals: [...odd, proposal] }
    await fs.writeFile(file, JSON.stringify(doc))
    const store = await openAutomationsStore(file)
    expect(store.readOnly).toBeUndefined()
    expect(store.state().botProposals).toEqual([proposal])
    // Nor as an old entry of Needs you.
    expect(store.state().unmigrated).toBeUndefined()

    const saved = async (): Promise<unknown[]> => (await onDisk()).botProposals as unknown[]
    for (const name of ['once', 'twice']) {
      await store.transact((s) => ({
        next: { ...s, automations: [{ ...one, name }] },
        result: null
      }))
      expect(await saved()).toHaveLength(odd.length + 1)
      expect(await saved()).toEqual(expect.arrayContaining([...odd, proposal]))
    }
    await change((s) => ({ ...s, botProposals: [] }))
    expect(await saved()).toEqual(odd)
    expect(Object.keys(await onDisk())).toEqual(['version', 'automations', 'bots', 'botProposals'])
  })

  it('the first bot makes it version 2, and every later save keeps the bots', async () => {
    await change((s) => ({ ...s, automations: [one] }))
    expect((await onDisk()).version).toBe(1)
    await change((s) => ({ ...s, bots: [bot], botProposals: [proposal] }))
    expect(await onDisk()).toMatchObject({ version: 2, bots: [bot], botProposals: [proposal] })

    await change((s) => ({ ...s, automations: [{ ...one, name: 'renamed' }] }))
    await change((s) => ({ ...s, automations: [] }))
    const store = await openAutomationsStore(file)
    expect(store.readOnly).toBeUndefined()
    expect(store.state()).toEqual({
      version: 2,
      automations: [],
      bots: [bot],
      botProposals: [proposal]
    })
  })

  it('stays version 2 after the last bot is removed, whatever a save writes', async () => {
    await change((s) => ({ ...s, bots: [bot] }))
    await change((s) => ({ ...s, bots: [] }))
    expect((await onDisk()).version).toBe(2)
    await change(() => ({ version: 1, automations: [one] }))
    expect((await onDisk()).version).toBe(2)
  })

  it('keeps the homes of removed bots, and one it cannot read makes the store read-only', async () => {
    const gone = { id: 'b-9', home: '/w/portal/.harnu/bots/eve' }
    await change((s) => ({ ...s, bots: [bot] }))
    await change((s) => ({ ...s, removedBots: [gone] }))
    await change((s) => ({ ...s, bots: [], automations: [one] }))
    expect((await openAutomationsStore(file)).state().removedBots).toEqual([gone])
    for (const bad of [[{ id: 'b-9' }], [{ ...gone, home: 'eve' }], [gone, null], 'text']) {
      const body = JSON.stringify({ version: 2, automations: [one], removedBots: bad })
      await fs.writeFile(file, body)
      expect((await openAutomationsStore(file)).readOnly, JSON.stringify(bad)).toMatch(/bot/)
      expect(await fs.readFile(file, 'utf8')).toBe(body)
    }
  })

  it('a bot that cannot be read makes the store read-only, and the file is not touched', async () => {
    const bots = path.dirname(bot.folder)
    for (const bad of [
      {},
      { ...bot, slug: '../..' },
      { ...bot, folder: 'here' },
      { ...bot, folder: '/' },
      { ...bot, folder: bots },
      { ...bot, folder: path.join(bots, 'ada', 'memory') },
      { ...bot, folder: path.join(bots, 'eve') },
      null
    ]) {
      const body = JSON.stringify({ version: 2, automations: [one], bots: [bot, bad] })
      await fs.writeFile(file, body)
      const store = await openAutomationsStore(file)
      expect(store.readOnly).toMatch(/bot/)
      expect(store.state().automations).toHaveLength(1)
      await expect(store.transact((s) => ({ next: s, result: null }))).rejects.toMatchObject({
        code: 'AUTOMATIONS_READ_ONLY'
      })
      expect(await fs.readFile(file, 'utf8')).toBe(body)
    }
  })
})
