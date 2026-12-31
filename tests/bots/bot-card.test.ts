// @vitest-environment jsdom
/**
 * Automations P8 S-6: bots on the main screen (design.md §6 "Bots", PRD §7.6), over the real view and
 * stores with a stubbed `window.api`. `owned by` is AC-26: a routine's row shows its bot's avatar with
 * "Owned by {bot}", and its subject is Personal unless the operator picks another.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import { useBotsStore } from '../../src/renderer/src/stores/bots'
import type { AutomationView, BotDraft, BotRow } from '../../src/preload'

const NOW = new Date(2026, 11, 9, 14, 0).getTime()
const NOTES = '/work/notes'
const at = (hour: number, minute = 0): number => new Date(2026, 11, 9, hour, minute).getTime()

function auto(over: Partial<AutomationView> & { id: string }): AutomationView {
  const folders = over.folders ?? [NOTES]
  return {
    name: over.id,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'times', days: [1, 2, 3, 4, 5], at: ['08:30'] }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'Plan the day.' },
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

function bot(over: Omit<Partial<BotRow>, 'bot'> & { bot?: Partial<BotRow['bot']> } = {}): BotRow {
  const { bot: own, ...rest } = over
  return {
    path: `${NOTES}/.harnu/bots/ada`,
    routines: ['plan', 'close'],
    today: [
      { automationId: 'plan', at: at(8, 30), state: 'done' },
      { automationId: 'close', at: at(18), state: 'next' }
    ],
    lastUseful: { at: at(13), line: 'Midday check is ready, 3 items moved to tomorrow' },
    notes: 2,
    journalDays: 1,
    proposals: [],
    unread: 0,
    ...rest,
    bot: {
      id: 'ada',
      name: 'Ada',
      home: 'repo',
      folder: NOTES,
      slug: 'ada',
      connectors: [],
      ...own
    }
  } as BotRow
}

const ITEMS = [
  auto({ id: 'plan', name: 'Morning plan', subject: 'personal', ownerBot: 'ada' }),
  auto({ id: 'close', name: 'Close the day', subject: 'personal', ownerBot: 'ada' }),
  auto({ id: 'deps', name: 'Dependency updates' })
]

let api: Record<string, ReturnType<typeof vi.fn>>
const mounted: VueWrapper[] = []
const body = (): DOMWrapper<Element> => new DOMWrapper(document.body)
const cards = (): DOMWrapper<Element>[] => body().findAll('[data-dsqa-part="bot-card"]')
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await flushPromises()
}

async function open(bots: BotRow[], items: AutomationView[] = ITEMS): Promise<VueWrapper> {
  api = {
    automationsList: vi.fn(async () => ({ items })),
    automationsNeeds: vi.fn(async () => []),
    automationsRuns: vi.fn(async () => []),
    automationsProjectRuns: vi.fn(async () => []),
    skillsAvailable: vi.fn(async () => []),
    githubPullsUrl: vi.fn(async () => null),
    botsList: vi.fn(async () => bots),
    botsGet: vi.fn(async (id: string) => ({
      row: bots.find((b) => b.bot.id === id),
      who: 'Plans my day.'
    })),
    botsSave: vi.fn(async () => ({ ok: true, row: bot() })),
    botsTalk: vi.fn(async () => ({ ok: false, error: 'gone' }))
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target, key: string) {
      return key in target ? target[key] : () => () => {}
    }
  })
  const w = mount(AutomationsView, { attachTo: document.body, global: { plugins: [i18n] } })
  mounted.push(w)
  await settle()
  return w
}

beforeEach(() => {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  localStorage.clear()
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
  vi.useRealTimers()
  i18n.global.locale.value = 'en'
})

it('a bot with no routine is something that exists: the header says all is quiet', async () => {
  await open([bot()], [])
  expect(body().text()).toContain('All quiet')
})

describe('the card', () => {
  it('sits between Needs you and Automations, and says what the bot did and does next', async () => {
    const w = await open([bot()])
    expect(w.findAll('[data-section]').map((s) => s.attributes('data-section'))).toEqual([
      'bots',
      'automations'
    ])
    const section = w.get('[data-section="bots"]')
    expect(section.attributes('aria-label')).toBe('Bots')
    expect(section.get('[data-dsqa-part="section-count"]').text()).toBe('1')
    const [card] = cards()
    expect(card.get('[data-dsqa-part="bot-avatar"]').text()).toBe('A')
    expect(card.get('[data-dsqa-part="bot-name"]').text()).toBe('Ada')
    expect(card.get('[data-dsqa-part="bot-line"]').text()).toBe(
      'Midday check is ready, 3 items moved to tomorrow'
    )
    expect(card.get('[data-dsqa-part="bot-caption"]').text()).toBe('notes · next at 18:00')
    expect(card.get('ol').attributes('aria-label')).toBe('Today')
    expect(card.findAll('li[data-state]').map((li) => li.attributes('data-state'))).toEqual([
      'passed',
      'current'
    ])
  })

  it('with no bot there is no section; with only a bot there is no first-use screen', async () => {
    const w = await open([])
    expect(w.find('[data-section="bots"]').exists()).toBe(false)
    w.unmount()
    mounted.pop()
    await open([bot({ routines: [], today: [], lastUseful: undefined })], [])
    expect(body().find('[data-dsqa-part="first-use"]').exists()).toBe(false)
    expect(cards()[0].text()).toContain('Nothing planned today.')
    expect(cards()[0].find('[data-dsqa-part="bot-line"]').exists()).toBe(false)
    expect(cards()[0].get('[data-dsqa-part="bot-caption"]').text()).toBe('notes')
  })

  it('a general bot says its short path, and a blocked one says why', async () => {
    await open([
      bot({
        path: '/Users/x/Harnu/bots/ada',
        blocked: 'homeGone',
        bot: { home: 'general', folder: '/Users/x/Harnu/bots/ada' }
      })
    ])
    const [card] = cards()
    expect(card.get('[data-dsqa-part="bot-caption"]').text()).toContain('~/Harnu/bots/ada')
    const line = card.get('[data-dsqa-part="bot-line"]')
    expect(line.text()).toBe(
      '/Users/x/Harnu/bots/ada is missing, so Ada does not run. Save its instructions to create it again.'
    )
    expect(line.attributes('title')).toBe(line.text())
    expect(line.attributes('data-warn')).toBeDefined()
  })

  it('a blocked bot does not promise its next time, and its reason is not cut', async () => {
    await open([bot({ blocked: 'homeGone' })])
    const [card] = cards()
    expect(card.get('[data-dsqa-part="bot-caption"]').text()).toBe('notes')
    expect(card.get('[data-dsqa-part="bot-line"]').classes()).not.toContain('truncate')
    // Nor does its track: what is to come is later, and no point is the current one.
    expect(card.findAll('li[data-state]').map((li) => li.attributes('data-state'))).toEqual([
      'passed',
      'later'
    ])
    expect(card.find('[aria-current]').exists()).toBe(false)
    await open([bot()])
    expect(cards()[0].get('[data-dsqa-part="bot-caption"]').text()).toMatch(/^notes · next at /)
    expect(cards()[0].get('[data-dsqa-part="bot-line"]').classes()).toContain('truncate')
  })

  describe('a routine that waits for a worker', () => {
    const waiting = (needsYou: boolean): AutomationView[] =>
      ITEMS.map((a) =>
        a.id === 'plan'
          ? {
              ...a,
              projects: [
                { ...a.projects[0], waitsFor: { worker: 'Merge the search box', needsYou } }
              ]
            }
          : a
      )
    const today: BotRow['today'] = [
      { automationId: 'plan', at: at(13, 30), state: 'next' },
      { automationId: 'close', at: at(18), state: 'later' }
    ]
    const TEXT = 'Waiting for the worker “Merge the search box”'
    const YOURS = 'Waiting until you answer the worker “Merge the search box” in Needs you'
    const caption = (id: string): DOMWrapper<Element> =>
      body().get(`[data-automation-id="${id}"] [data-dsqa-part="automation-caption"]`)

    it('says so on its row and on the card, and not on the rows of others', async () => {
      await open([bot({ today })], waiting(false))
      expect(caption('plan').text()).toBe(TEXT)
      expect(caption('plan').attributes('data-warn')).toBeUndefined()
      expect(caption('close').text()).not.toContain('Waiting')
      expect(cards()[0].get('[data-dsqa-part="bot-caption"]').text()).toBe(`notes · ${TEXT}`)
    })

    it('says that the operator holds it, in both languages', async () => {
      await open([bot({ today })], waiting(true))
      expect(caption('plan').text()).toBe(YOURS)
      expect(caption('plan').attributes('title')).toBe(YOURS)
      expect(caption('plan').attributes('data-warn')).toBe('')
      i18n.global.locale.value = 'pt-BR'
      await settle()
      expect(caption('plan').text()).toBe(
        'Esperando você responder ao worker “Merge the search box” em Precisa de você'
      )
    })

    it('says so on the page of the bot and of the routine', async () => {
      await open([bot({ today })], waiting(true))
      await cards()[0].get('[data-action="open-bot"]').trigger('click')
      await settle()
      const lines = body().findAll('[data-dsqa-part="today-line"]')
      expect(lines.map((l) => l.text())).toEqual([YOURS, 'in 4 hours'])
      const routine = body()
        .findAll('[data-row-main]')
        .find((r) => r.text().includes('Morning plan'))!
      expect(routine.text()).toContain(YOURS)
      await routine.trigger('click')
      await settle()
      const row = body().get('[data-dsqa-part="waiting-row"]')
      expect(row.text()).toContain('notes')
      expect(row.text()).toContain(YOURS)
      expect(row.find('button').exists()).toBe(false)
    })
  })

  it('the whole card opens the bot, Talk only talks', async () => {
    await open([bot()])
    await cards()[0].get('[data-action="talk"]').trigger('click')
    await settle()
    expect(api.botsTalk).toHaveBeenCalledWith('ada')
    expect(useAutomationsStore().nav).toEqual({ view: 'main' })
    expect(useBotsStore().dialog).toBeNull()
    await cards()[0].get('[data-dsqa-part="bot-caption"]').trigger('click')
    expect(useAutomationsStore().nav).toEqual({ view: 'bot', id: 'ada' })
    expect(useBotsStore().dialog).toBeNull()
  })

  it('the search covers bots, and only sections with a hit show', async () => {
    const w = await open([bot(), bot({ bot: { id: 'rex', name: 'Réx', slug: 'rex' } })])
    const sections = async (text: string): Promise<(string | undefined)[]> => {
      useAutomationsStore().appliedQuery = text
      await settle()
      return w.findAll('[data-section]').map((s) => s.attributes('data-section'))
    }
    expect(await sections('rex')).toEqual(['bots'])
    expect(cards()).toHaveLength(1)
    expect(await sections('dependency')).toEqual(['automations'])
    expect(await sections('nothing like this')).toEqual([])
    expect(w.get('[data-dsqa-part="no-hits"]').text()).toContain('nothing like this')
  })

  it('reads the bots again when the next time has come', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(NOW)
    await open([bot()])
    api.botsList.mockClear()
    vi.setSystemTime(at(17, 58))
    vi.advanceTimersByTime(60_000)
    await settle()
    expect(api.botsList).not.toHaveBeenCalled()
    vi.setSystemTime(at(18, 0))
    vi.advanceTimersByTime(60_000)
    await settle()
    expect(api.botsList).toHaveBeenCalledTimes(1)
  })
})

describe('owned by', () => {
  const owners = (): (string | undefined)[] =>
    body()
      .findAll('[data-dsqa-part="automation-row"]')
      .map((r) => r.find('[data-dsqa-part="owner"]'))
      .map((o) => (o.exists() ? `${o.text()} | ${o.attributes('title')}` : undefined))

  it("a routine's row shows its bot's avatar, in both groupings and in the project", async () => {
    await open([bot()])
    const drawn = ['A | Owned by Ada', undefined, 'A | Owned by Ada']
    expect(owners()).toEqual(drawn) // Close the day, Dependency updates, Morning plan
    useAutomationsStore().setGrouping('subject')
    await settle()
    expect(owners().filter(Boolean)).toEqual(['A | Owned by Ada', 'A | Owned by Ada'])
    useAutomationsStore().open('project', NOTES)
    await settle()
    expect(owners()).toEqual(drawn)
    const [owner] = body().findAll('[data-dsqa-part="owner"]')
    expect(owner.attributes('aria-label')).toBe('Owned by Ada')
    expect(owner.attributes('role')).toBe('img')
  })

  it('a routine whose bot is gone shows no avatar', async () => {
    await open([])
    expect(owners()).toEqual([undefined, undefined, undefined])
  })

  /** Add a routine in the form of Ada and save her: what `bots:save` gets. */
  async function added(pickSubject?: string): Promise<BotDraft['newRoutines'][number]> {
    await open([bot()])
    useBotsStore().openEdit('ada')
    await settle()
    await body().get('[data-test="add-routine"]').trigger('click')
    await settle()
    await body().get('#automation-name').setValue('Evening notes')
    await body().get('[data-field="prompt"] textarea').setValue('Close my notes.')
    if (pickSubject) {
      await body().get('[data-test="more"]').trigger('click')
      const pill = body()
        .findAll('[role="radio"]')
        .find((r) => r.text() === pickSubject)
      await pill!.trigger('click')
    }
    await body().get('[data-test="save"]').trigger('click')
    await settle()
    await body().get('[data-test="bot-save"]').trigger('click')
    await settle()
    expect(api.botsSave).toHaveBeenCalledTimes(1)
    const [draft] = api.botsSave.mock.calls[0] as [BotDraft]
    expect(draft.newRoutines).toHaveLength(1)
    return draft.newRoutines[0]
  }

  it("a new routine's subject is Personal, not Upkeep", async () => {
    const routine = await added()
    expect(routine).toMatchObject({ name: 'Evening notes', subject: 'personal' })
    expect(routine).not.toHaveProperty('folders')
    expect(routine).not.toHaveProperty('id')
  })

  it('unless the operator picks another', async () => {
    expect((await added('Alerts')).subject).toBe('alerts')
  })

  it('an ordinary new automation stays under Upkeep', async () => {
    await open([bot()])
    api.automationsSave = vi.fn(async (d: AutomationView) => auto({ ...d, id: 'new' }))
    useAutomationsStore().openNew(NOTES)
    await settle()
    await body().get('#automation-name').setValue('Sweep')
    await body().get('[data-field="prompt"] textarea').setValue('Sweep.')
    await body().get('[data-test="save"]').trigger('click')
    await settle()
    expect(api.automationsSave.mock.calls[0][0]).toMatchObject({ subject: 'upkeep' })
  })
})
