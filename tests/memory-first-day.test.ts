// @vitest-environment jsdom
/**
 * Memory chapter 6, first day (design.md §6 — Memory pane): the import is offered at the foot of
 * every tab until it is closed or nothing waits, and a switched-off folder is turned on in place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { useMemoryStore } from '../src/renderer/src/stores/memory'
import type { AnyHelperPane } from '../src/renderer/src/stores/helpers'
import type { MemoryImportState } from '../src/preload'

const FOLDER = '/work/example-web'
const OTHER = '/work/web-api'

let exists: boolean
let notes: boolean
let digests: boolean
/** A switch that cannot be flipped answers this way. */
let refuses: boolean
let importState: MemoryImportState
let push: (folder: string, state: MemoryImportState) => void
let sent: string[]
let set: string[]
let pinia: Pinia
const panes: VueWrapper[] = []

beforeEach(() => {
  exists = true
  notes = true
  digests = true
  refuses = false
  importState = { phase: 'idle' }
  sent = []
  set = []
  localStorage.clear()
  i18n.global.locale.value = 'en'
  const api: Record<string, unknown> = {
    memoryRead: async () => ({
      ok: true,
      data: exists
        ? { exists: true, hot: '# Where we left off\n', decisions: null, timeline: [] }
        : { exists: false, hot: null, decisions: null, timeline: [] }
    }),
    memoryHandoffInjectionGet: async () => ({ ok: true, enabled: notes }),
    memoryHandoffInjectionSet: async (_folder: string, enabled: boolean) => {
      set.push(`notes ${enabled}`)
      if (refuses) return { ok: false, code: 'denied' }
      notes = enabled
      return { ok: true, enabled }
    },
    memorySessionDigestsGet: async () => ({ ok: true, enabled: digests }),
    memorySessionDigestsSet: async (_folder: string, enabled: boolean) => {
      set.push(`digests ${enabled}`)
      if (refuses) return { ok: false, code: 'denied' }
      digests = enabled
      return { ok: true, enabled }
    },
    memoryLastInjection: async () => ({ ok: true, last: null }),
    hooksStatus: async () => ({ enabled: true, injectPerSession: true }),
    memoryImport: async (folder: string, action: string) => {
      if (action !== 'state') sent.push(action)
      return { ok: true, checkout: folder, state: importState }
    },
    onMemoryImportChanged: (cb: (c: { checkout: string; state: MemoryImportState }) => void) => {
      push = (checkout, state) => cb({ checkout, state })
      return () => {}
    },
    memoryGlobalList: async () => ({ ok: true, data: { accepted: [], pending: [] } }),
    memoryGraph: async () => ({ ok: false }),
    memoryConsolidationView: async () => ({ ok: false })
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, p: string) => t[p] ?? (p.startsWith('on') ? () => () => {} : vi.fn(async () => null))
  })
  restart()
})

afterEach(() => {
  for (const pane of panes.splice(0)) pane.unmount()
  i18n.global.locale.value = 'en'
  document.body.innerHTML = ''
})

/** What a restart of the app leaves: nothing in memory, only what was written down. */
function restart(): void {
  for (const pane of panes.splice(0)) pane.unmount()
  importState = { phase: 'idle' }
  pinia = createPinia()
  setActivePinia(pinia)
}

async function open(folder = FOLDER): Promise<VueWrapper> {
  const pane = mount(MemoryPane, {
    props: {
      pane: { id: 'h-memory', type: 'memory', folder } as AnyHelperPane,
      worktreePath: folder
    },
    global: { plugins: [pinia, i18n] },
    attachTo: document.body
  })
  panes.push(pane)
  await flushPromises()
  return pane
}

async function tab(pane: VueWrapper, name: string): Promise<void> {
  await pane
    .findAll('[role="tab"]')
    .find((t) => t.text() === name)!
    .trigger('click')
  await flushPromises()
}

const strip = (pane: VueWrapper): ReturnType<VueWrapper['find']> =>
  pane.find('[data-testid="memory-import"]')
const importButton = (pane: VueWrapper): ReturnType<VueWrapper['find']> =>
  strip(pane)
    .findAll('button')
    .find((b) => b.text() === en.memoryPane.import.open)! as ReturnType<VueWrapper['find']>
const closeButton = (pane: VueWrapper): ReturnType<VueWrapper['find']> =>
  pane.find(`[data-testid="memory-import"] button[aria-label="${en.memoryPane.import.dismiss}"]`)

async function arrive(state: MemoryImportState, folder = FOLDER): Promise<void> {
  // Main holds what it pushed, and answers it to the next question.
  importState = state
  push(folder, state)
  await flushPromises()
}

const TABS = ['now', 'decisions', 'sessions', 'graph', 'review']

describe('the first day', () => {
  it('the strip offers the import on every tab', async () => {
    const pane = await open()
    for (const name of TABS) {
      await tab(pane, name)
      expect(strip(pane).text(), name).toContain(en.memoryPane.import.offer)
      expect(importButton(pane).exists(), name).toBe(true)
      expect(closeButton(pane).exists(), name).toBe(true)
      expect(closeButton(pane).attributes('title')).toBe(en.memoryPane.import.dismiss)
      // At the foot, after the scroll body: it can move nothing above itself.
      expect(strip(pane).element.nextElementSibling, name).toBeNull()
    }
    // The press counts and asks in the strip, on whichever tab it was made.
    await tab(pane, 'now')
    await importButton(pane).trigger('click')
    await flushPromises()
    expect(sent).toEqual(['scan'])
    await arrive({
      phase: 'ready',
      count: 2,
      from: '2026-03-04',
      to: '2026-04-09',
      gone: 0,
      beforeOn: 0,
      skipped: {}
    })
    await tab(pane, 'decisions')
    expect(strip(pane).text()).toContain('2 sessions to import')

    i18n.global.locale.value = 'pt-BR'
    await arrive({ phase: 'idle' })
    expect(strip(pane).text()).toContain(ptBR.memoryPane.import.offer)
    expect(strip(pane).text()).toContain(ptBR.memoryPane.import.open)
  })

  it('goes back to the sessions tab once nothing waits, also after a restart', async () => {
    let pane = await open()
    await arrive({ phase: 'idle', complete: true })
    expect(strip(pane).exists()).toBe(false)
    await tab(pane, 'sessions')
    expect(strip(pane).text()).toBe(en.memoryPane.import.open)
    expect(closeButton(pane).exists()).toBe(false)

    restart()
    pane = await open()
    expect(strip(pane).exists()).toBe(false)
  })

  it('counts a finished run that left nothing as nothing waiting', async () => {
    let pane = await open()
    await arrive({ phase: 'done', total: 2, counts: { written: 2, failed: 0, skipped: {} } })
    restart()
    pane = await open()
    expect(strip(pane).exists()).toBe(false)
  })

  it('still offers what a run left waiting', async () => {
    const left: MemoryImportState[] = [
      { phase: 'done', total: 2, counts: { written: 1, failed: 1, skipped: {} } },
      {
        phase: 'done',
        total: 2,
        stopped: 'operator',
        counts: { written: 1, failed: 0, skipped: {} }
      },
      { phase: 'done', total: 1, counts: { written: 1, failed: 0, skipped: { running: 1 } } },
      { phase: 'nothing', skipped: { off: 3 } },
      { phase: 'nothing', skipped: { busy: 1 } },
      { phase: 'done', total: 1, counts: { written: 1, failed: 0, skipped: { unchecked: 1 } } }
    ]
    for (const state of left) {
      localStorage.clear()
      restart()
      await open()
      await arrive(state)
      restart()
      const pane = await open()
      expect(strip(pane).text(), JSON.stringify(state)).toContain(en.memoryPane.import.offer)
    }
  })

  it('a closed strip stays closed', async () => {
    let pane = await open()
    await arrive({ phase: 'scanning', done: 0, total: 0 })
    expect(closeButton(pane).exists()).toBe(false)
    await arrive({ phase: 'idle' })

    closeButton(pane).element.focus()
    await closeButton(pane).trigger('click')
    await flushPromises()
    expect(strip(pane).exists()).toBe(false)
    // The keyboard stays in the pane.
    expect(pane.element.contains(document.activeElement)).toBe(true)
    await tab(pane, 'decisions')
    expect(strip(pane).exists()).toBe(false)
    await tab(pane, 'sessions')
    expect(strip(pane).text()).toContain(en.memoryPane.import.offer)
    expect(importButton(pane).exists()).toBe(true)
    expect(closeButton(pane).exists()).toBe(false)

    restart()
    pane = await open()
    expect(strip(pane).exists()).toBe(false)
    await tab(pane, 'sessions')
    expect(importButton(pane).exists()).toBe(true)
    expect(closeButton(pane).exists()).toBe(false)

    // A memory with nothing in it is the other of today's places.
    restart()
    exists = false
    pane = await open()
    expect(importButton(pane).exists()).toBe(true)
    expect(closeButton(pane).exists()).toBe(false)

    // Only that repository's offer was closed.
    exists = true
    const other = await open(OTHER)
    expect(closeButton(other).exists()).toBe(true)
  })

  it('moves nothing under the pointer when the offer is closed on the sessions tab', async () => {
    const pane = await open()
    await tab(pane, 'sessions')
    const cells = (): number => importButton(pane).element.parentElement!.childElementCount
    const before = cells()
    closeButton(pane).element.focus()
    await closeButton(pane).trigger('click')
    await flushPromises()
    expect(cells()).toBe(before)
    // The keyboard lands on the button that is left.
    expect(document.activeElement).toBe(importButton(pane).element)
  })

  it('holds the closed cell through a tab round trip, until the pane is opened again', async () => {
    const after = (pane: VueWrapper): Element | null =>
      importButton(pane).element.nextElementSibling
    const pane = await open()
    await closeButton(pane).trigger('click')
    await flushPromises()
    await tab(pane, 'sessions')
    expect(after(pane)).not.toBeNull()
    await tab(pane, 'now')
    await tab(pane, 'sessions')
    expect(after(pane)).not.toBeNull()

    // Another folder, and back: the folder changed, so nothing is held.
    for (const folder of [OTHER, FOLDER]) {
      await pane.setProps({
        pane: { id: 'h-memory', type: 'memory', folder } as AnyHelperPane,
        worktreePath: folder
      })
      await flushPromises()
    }
    expect(after(pane)).toBeNull()

    const again = await open()
    await tab(again, 'sessions')
    expect(after(again)).toBeNull()
  })

  it('keeps the closed offer for the repository, not the folder it was closed in', async () => {
    const api = (window as unknown as { api: Record<string, unknown> }).api
    api.memoryImport = async () => ({
      ok: true,
      checkout: '/work/example-web-main',
      state: importState
    })
    await closeButton(await open()).trigger('click')
    await flushPromises()
    restart()
    const worktree = await open(OTHER)
    expect(strip(worktree).exists()).toBe(false)
    await tab(worktree, 'sessions')
    expect(closeButton(worktree).exists()).toBe(false)
  })

  it('says summaries in every sentence of the screen, in both languages', () => {
    const words = (node: object): string[] =>
      Object.values(node).flatMap((v) => (typeof v === 'string' ? [v] : words(v as object)))
    // Every string of the pane, tooltips included, and the folder menu's toast about the switch.
    const toast = [en, ptBR].map((m) => m.folderMenu.sessionDigestsStopped)
    for (const said of [en, ptBR].flatMap((m) => words(m.memoryPane)).concat(toast))
      expect(said).not.toMatch(/digest/i)
  })
})

describe('a folder that is switched off', () => {
  const line = (pane: VueWrapper): ReturnType<VueWrapper['find']> =>
    pane.find('[data-testid="memory-injection-line"]')
  const turnOn = (pane: VueWrapper): ReturnType<VueWrapper['find']> =>
    pane
      .findAll('button')
      .filter((b) => !b.element.closest('[data-testid="memory-import"]'))
      .find((b) => b.text() === en.memoryPane.turnOn)! as ReturnType<VueWrapper['find']>
  const namesNoMenu = (text: string): void => {
    expect(text).not.toContain(en.folderMenu.folderSettings)
  }

  it('a switched-off folder turns on in place', async () => {
    const cases = [
      { n: false, d: true, says: en.memoryPane.injection.notGiven, flips: ['notes true'] },
      { n: true, d: false, says: en.memoryPane.empty.off, flips: ['digests true'] },
      {
        n: false,
        d: false,
        says: en.memoryPane.injection.bothOff,
        flips: ['digests true', 'notes true']
      }
    ]
    for (const c of cases) {
      restart()
      notes = c.n
      digests = c.d
      set = []
      const pane = await open()
      expect(line(pane).text()).toContain(c.says)
      // With the notes on, the line still says what a session was last given.
      expect(line(pane).text().includes(en.memoryPane.injection.none)).toBe(c.n)
      namesNoMenu(line(pane).text())
      turnOn(pane).element.focus()
      await turnOn(pane).trigger('click')
      await flushPromises()
      expect([...set].sort()).toEqual(c.flips)
      expect(line(pane).text()).toBe(en.memoryPane.injection.none)
      expect(turnOn(pane)).toBeUndefined()
      // The button that had the keyboard is gone: the keyboard stays in the pane.
      expect(pane.element.contains(document.activeElement)).toBe(true)
    }

    // No memory yet and digests off: the empty pane has the button too.
    restart()
    exists = false
    digests = false
    set = []
    const pane = await open()
    expect(pane.text()).toContain(en.memoryPane.empty.off)
    expect(pane.text()).not.toContain(en.memoryPane.empty.body)
    namesNoMenu(pane.text())
    await turnOn(pane).trigger('click')
    await flushPromises()
    expect(set).toEqual(['digests true'])
    expect(pane.text()).toContain(en.memoryPane.empty.body)
    expect(turnOn(pane)).toBeUndefined()
  })

  it('says a switch could not be flipped, and keeps the button to try again', async () => {
    refuses = true
    digests = false
    for (const empty of [false, true]) {
      restart()
      exists = !empty
      const pane = await open()
      await turnOn(pane).trigger('click')
      await flushPromises()
      expect(pane.get('[role="alert"]').text()).toBe(en.memoryPane.turnOnFailed)
      expect(turnOn(pane).exists()).toBe(true)
    }
  })

  it('says the summaries are off and then what a session was last given', async () => {
    digests = false
    const said = line(await open()).text()
    expect(said).toContain(`${en.memoryPane.empty.off} ${en.memoryPane.injection.none}`)
  })

  it('keeps the hooks and last-injected words while the summaries are off', async () => {
    digests = false
    const api = (window as unknown as { api: Record<string, unknown> }).api

    api.hooksStatus = async () => ({ enabled: false, injectPerSession: false })
    expect(line(await open()).text()).toContain(
      `${en.memoryPane.empty.off} ${en.memoryPane.injection.hooksOff}`
    )

    restart()
    api.hooksStatus = async () => ({ enabled: true, injectPerSession: true })
    api.memoryLastInjection = async () => ({
      ok: true,
      last: {
        at: '2026-12-23T10:42:00.000Z',
        source: 'startup',
        chars: 812,
        sessionId: 'a1b2c3d4-0000-4000-8000-000000000000',
        branch: 'feat/search-box',
        snapshot: false,
        promptChars: 0
      }
    })
    const said = line(await open()).text()
    expect(said).toContain(en.memoryPane.empty.off)
    expect(said).toContain('812')
    expect(said).toContain('a1b2c3d4')
  })

  // A shorter refusal in place of a two-line sentence would pull the note up under the pointer.
  it('keeps the room the sentence had while it says a switch could not be flipped', async () => {
    refuses = true
    notes = false
    const pane = await open()
    await turnOn(pane).trigger('click')
    await flushPromises()
    const held = line(pane)
      .findAll('span')
      .find((s) => s.classes().includes('invisible'))
    expect(held?.text()).toBe(en.memoryPane.injection.notGiven)
    expect(held?.attributes('aria-hidden')).toBe('true')
    // Both sit in the same grid cell, so the taller of the two sets the height.
    for (const cell of [held!, pane.get('[role="alert"]')])
      expect(cell.classes()).toEqual(expect.arrayContaining(['col-start-1', 'row-start-1']))
  })

  const turnOns = (pane: VueWrapper): ReturnType<VueWrapper['findAll']> =>
    pane.findAll('button').filter((b) => b.text() === en.memoryPane.turnOn)
  const press = async (pane: VueWrapper): Promise<void> => {
    await turnOn(pane).trigger('click')
    await flushPromises()
  }

  it('counts again once the summaries are on, whoever turned them on', async () => {
    digests = false
    let pane = await open()
    await arrive({ phase: 'off', folder: FOLDER })
    await press(pane)
    expect(sent).toEqual(['scan'])

    // The folder menu writes through the same store.
    restart()
    digests = false
    sent = []
    pane = await open()
    await arrive({ phase: 'off', folder: FOLDER })
    expect(sent).toEqual([])
    await useMemoryStore().setSessionDigestsEnabled(FOLDER, true)
    await flushPromises()
    expect(sent).toEqual(['scan'])

    // Turned on while the pane was closed: main still holds the old answer.
    restart()
    sent = []
    importState = { phase: 'off', folder: FOLDER }
    await open()
    expect(sent).toEqual(['scan'])
  })

  it('does not count again while main still has the folder off', async () => {
    await open()
    // Switched off from elsewhere: the pane's copy is behind.
    digests = false
    await arrive({ phase: 'off', folder: FOLDER })
    expect(sent).toEqual([])
  })

  it('leaves an "off" answer to the folder that asked', async () => {
    // Summaries off in the checkout and on in a worktree: both panes open, one shared count.
    const WORKTREE = OTHER
    const api = (window as unknown as { api: Record<string, unknown> }).api
    const asked: string[] = []
    api.memorySessionDigestsGet = async (folder: string) => ({
      ok: true,
      enabled: folder === WORKTREE || digests
    })
    api.memoryImport = async (folder: string, action: string) => {
      if (action !== 'state') asked.push(`${action} ${folder}`)
      return { ok: true, checkout: FOLDER, state: importState }
    }
    digests = false
    const worktree = await open(WORKTREE)
    const checkout = await open(FOLDER)
    await arrive({ phase: 'off', folder: FOLDER })
    expect(asked).toEqual([])
    expect(strip(checkout).text()).toContain(en.memoryPane.import.off)
    // The worktree is not off: its strip keeps the offer, and its button works.
    expect(strip(worktree).text()).not.toContain(en.memoryPane.import.off)
    expect(importButton(worktree).exists()).toBe(true)

    await useMemoryStore().setSessionDigestsEnabled(FOLDER, true)
    await flushPromises()
    expect(asked).toEqual([`scan ${FOLDER}`])
  })

  it('never has two "Turn on" buttons for the summaries on one screen', async () => {
    for (const memory of [true, false]) {
      restart()
      exists = memory
      digests = false
      const pane = await open()
      await arrive({ phase: 'off', folder: FOLDER })
      expect(strip(pane).text()).toContain(en.memoryPane.import.off)
      expect(turnOns(pane), `memory ${memory}`).toHaveLength(1)
      expect(turnOns(pane)[0].element.closest('[data-testid="memory-import"]')).toBeNull()
      // Where the pane offers none, the strip's own is there.
      await tab(pane, memory ? 'sessions' : 'review')
      expect(turnOns(pane), `memory ${memory}`).toHaveLength(1)
      expect(turnOns(pane)[0].element.closest('[data-testid="memory-import"]')).not.toBeNull()
    }
  })

  it('drops the failure words when a switch changes by another way', async () => {
    notes = false
    digests = false
    refuses = true
    const pane = await open()
    await press(pane)
    expect(pane.find('[role="alert"]').exists()).toBe(true)

    refuses = false
    const store = useMemoryStore()
    await store.setInjectionEnabled(FOLDER, true)
    await flushPromises()
    expect(pane.find('[role="alert"]').exists()).toBe(false)
    expect(line(pane).attributes('title')).toContain(en.memoryPane.empty.off)
    await store.setSessionDigestsEnabled(FOLDER, true)
    await flushPromises()
    // Nothing is off, so nothing to hover says a press failed.
    expect(line(pane).attributes('title')).toBe(en.memoryPane.injection.none)
    await store.setSessionDigestsEnabled(FOLDER, false)
    await flushPromises()
    expect(pane.find('[role="alert"]').exists()).toBe(false)
  })

  it('drops the failure words on a reload and on a press that works', async () => {
    notes = false
    refuses = true
    const pane = await open()
    await press(pane)
    await pane.get(`button[aria-label="${en.memoryPane.reload}"]`).trigger('click')
    await flushPromises()
    expect(pane.find('[role="alert"]').exists()).toBe(false)
    await press(pane)
    expect(pane.find('[role="alert"]').exists()).toBe(true)
    refuses = false
    await press(pane)
    expect(pane.find('[role="alert"]').exists()).toBe(false)
    expect(line(pane).attributes('title')).toBe(en.memoryPane.injection.none)
  })

  it('keeps the button after a half-failed press, and presses only what is still off', async () => {
    const api = (window as unknown as { api: Record<string, unknown> }).api
    const write = api.memoryHandoffInjectionSet
    api.memoryHandoffInjectionSet = async () => {
      set.push('notes refused')
      throw new Error('EISDIR')
    }
    for (const empty of [false, true]) {
      restart()
      exists = !empty
      notes = false
      digests = false
      set = []
      const pane = await open()
      await press(pane)
      expect(pane.get('[role="alert"]').text(), `empty ${empty}`).toBe(en.memoryPane.turnOnFailed)
      expect(turnOn(pane), `empty ${empty}`).toBeDefined()
      set = []
      await press(pane)
      expect(set).toEqual(['notes refused'])
    }
    api.memoryHandoffInjectionSet = write
    const pane = panes.at(-1)!
    set = []
    await press(pane)
    expect(set).toEqual(['notes true'])
    expect(turnOn(pane)).toBeUndefined()
    expect(pane.text()).toContain(en.memoryPane.empty.body)
  })

  it('offers no "Turn on" while the switch file cannot be read', async () => {
    const api = (window as unknown as { api: Record<string, unknown> }).api
    api.memorySessionDigestsGet = async () => ({
      ok: false,
      code: 'switch-unreadable',
      file: '/work/session-digests.json'
    })
    notes = false
    for (const empty of [false, true]) {
      restart()
      exists = !empty
      const pane = await open()
      expect(turnOns(pane), `empty ${empty}`).toHaveLength(0)
    }
  })

  it('says it in Portuguese', async () => {
    i18n.global.locale.value = 'pt-BR'
    notes = false
    const pane = await open()
    expect(line(pane).text()).toContain(ptBR.memoryPane.injection.notGiven)
    expect(line(pane).text()).toContain(ptBR.memoryPane.turnOn)
  })
})
