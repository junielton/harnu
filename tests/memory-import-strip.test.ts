// @vitest-environment jsdom
/**
 * The import strip of the Memory pane (design.md §6) for keyboard and screen-reader use: its
 * progress has a name, its result is announced, and focus stays with it as its buttons change.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import MemoryImportStrip from '../src/renderer/src/components/MemoryImportStrip.vue'
import { useMemoryImportStore } from '../src/renderer/src/stores/memory-import'
import type { MemoryImportState } from '../src/preload'

const FOLDER = '/w/org-a/api-gateway'
const READY: MemoryImportState = {
  phase: 'ready',
  count: 2,
  from: '2026-03-04',
  to: '2026-04-09',
  gone: 0,
  beforeOn: 0,
  skipped: {}
}
const DONE: MemoryImportState = {
  phase: 'done',
  total: 2,
  counts: { written: 2, failed: 0, skipped: {} }
}

let change: (state: MemoryImportState) => void
let wrapper: VueWrapper

beforeEach(async () => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = {
    memoryImport: async () => ({ ok: true, checkout: FOLDER, state: { phase: 'idle' } }),
    onMemoryImportChanged: (cb: (c: { checkout: string; state: MemoryImportState }) => void) => {
      change = (state) => cb({ checkout: FOLDER, state })
      return () => {}
    }
  }
  wrapper = mount(MemoryImportStrip, {
    props: { folder: FOLDER },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await flushPromises()
})

afterEach(() => wrapper.unmount())

async function push(state: MemoryImportState): Promise<void> {
  change(state)
  await flushPromises()
}

const announced = (): string => wrapper.find('[aria-live="polite"]').text()
const focused = (): string => (document.activeElement as HTMLElement).textContent!.trim()

describe('the import store', () => {
  // A pane mounted over an api that answers nothing must not leave a rejection behind.
  it('keeps what it has when the call answers nothing', async () => {
    ;(window as unknown as { api: { memoryImport: () => Promise<undefined> } }).api.memoryImport =
      async () => undefined
    await expect(useMemoryImportStore().send(FOLDER, 'state')).resolves.toBeUndefined()
    expect(useMemoryImportStore().peek(FOLDER)).toEqual({ phase: 'idle' })
  })
})

describe('the import strip on what is sent', () => {
  // With consolidation on, a recent imported session goes to the model later, so the strip may
  // promise nothing beyond the import itself. One sentence for both cases: nothing moves.
  it('says nothing is sent now, and that with consolidation on a model may read the import', async () => {
    await push(READY)
    expect(wrapper.text()).toContain(
      'Nothing is sent now. With consolidation on, a model may read what you import.'
    )
    i18n.global.locale.value = 'pt-BR'
    await flushPromises()
    expect(wrapper.text()).toContain(ptBR.memoryPane.import.local)
    expect(ptBR.memoryPane.import.local).toMatch(/consolida/i)
    // What is imported may be read by a model: the one place that says so before it happens.
    expect(ptBR.memoryPane.import.local).toMatch(/modelo pode ler o que você importar/)
    expect(en.memoryPane.import.local).toMatch(/model may read what you import/)
  })
})

describe('the import strip against a double-click', () => {
  // The first click counts; where it landed, the second one would press the Import just shown.
  it('does not start on the second click of a double-click, and does on one click', async () => {
    const sent: string[] = []
    ;(window as unknown as { api: { memoryImport: unknown } }).api.memoryImport = async (
      action: unknown,
      folder: unknown
    ) => {
      sent.push(JSON.stringify([action, folder]))
      return { ok: true, checkout: FOLDER, state: READY }
    }
    await push(READY)
    const run = wrapper.findAll('button')[0]!
    await run.trigger('click', { detail: 2 })
    expect(sent.filter((c) => c.includes('start'))).toEqual([])
    await run.trigger('click', { detail: 1 })
    expect(sent.filter((c) => c.includes('start'))).toHaveLength(1)
  })
})

describe('the second click of a double-click', () => {
  it('presses no button of the strip, Cancel included', async () => {
    const sent: string[] = []
    ;(window as unknown as { api: { memoryImport: unknown } }).api.memoryImport = async (
      action: unknown,
      folder: unknown
    ) => {
      sent.push(JSON.stringify([action, folder]))
      return { ok: true, checkout: FOLDER, state: READY }
    }
    await push(READY)
    for (const button of wrapper.findAll('button')) await button.trigger('click', { detail: 2 })
    expect(sent.filter((c) => /start|dismiss|stop|scan/.test(c))).toEqual([])
  })

  it('says how many sessions git could not check, in both languages', async () => {
    await push({ phase: 'nothing', skipped: { unchecked: 2 } })
    expect(wrapper.text()).toContain('2 git could not check')
    expect(wrapper.text()).toContain('try again')
    i18n.global.locale.value = 'pt-BR'
    await push({ phase: 'nothing', skipped: { unchecked: 1 } })
    expect(wrapper.text()).toContain(ptOne('skip', 'unchecked'))
  })
})

/** The singular form of a Brazilian sentence, as the locale file words it. */
function ptOne(...path: string[]): string {
  const found = path.reduce<unknown>(
    (node, key) => (node as Record<string, unknown>)[key],
    ptBR.memoryPane.import
  )
  return String(found)
    .split(' | ')[0]!
    .replace(/\{(count|total)\}/, '1')
}

describe('the import strip’s words', () => {
  const one: MemoryImportState = {
    phase: 'done',
    total: 4,
    counts: { written: 1, failed: 1, skipped: { 'too-short': 1, busy: 1, running: 1 } }
  }

  it('counts one in the singular, in both languages', async () => {
    await push(one)
    expect(wrapper.text()).toContain('1 running or active in the last 5 minutes')
    await push({ phase: 'running', done: 0, total: 1 })
    expect(announced()).toBe('Writing summaries for 1 session…')
    await push({ ...READY, beforeOn: 1 })
    expect(wrapper.text()).toContain('1 ran before summaries were turned back on')

    i18n.global.locale.value = 'pt-BR'
    await push(one)
    const strip = wrapper.text()
    expect(strip).toContain(ptOne('failed'))
    expect(strip).toContain(ptOne('skip', 'too-short'))
    expect(strip).toContain(ptOne('skip', 'busy'))
    expect(strip).toContain(ptOne('skip', 'running'))
    await push({ phase: 'running', done: 0, total: 1 })
    expect(announced()).toBe(ptOne('writingStarted'))
    await push({ ...READY, beforeOn: 1 })
    expect(wrapper.text()).toContain(ptOne('beforeOn'))
  })

  it('stops saying sessions are missing once none waits, and keeps the button', async () => {
    await push({ phase: 'idle' })
    expect(wrapper.text()).toContain('Older sessions may not be in memory.')
    await push({ phase: 'idle', complete: true })
    expect(wrapper.text()).toBe('Import older sessions')
  })
})

describe('the import strip under the pointer', () => {
  // The buttons hold their height on screen: the row is bottom-aligned and nothing is below it.
  it('keeps the progress bar above the row of the buttons', async () => {
    await push({ phase: 'running', done: 1, total: 4 })
    const bar = wrapper.find('[role="progressbar"]').element
    const row = wrapper.find('button').element.parentElement!
    expect(row.classList.contains('items-end')).toBe(true)
    expect(bar.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(row.nextElementSibling).toBeNull()
  })
})

describe('the import strip for a screen reader', () => {
  it('names its progress bar', async () => {
    await push({ phase: 'running', done: 1, total: 4 })
    expect(wrapper.find('[role="progressbar"]').attributes('aria-label')).toBeTruthy()
  })

  it('announces the run once, not every session, and then how it ended', async () => {
    await push({ phase: 'running', done: 1, total: 400 })
    const first = announced()
    expect(first).toContain('400')
    await push({ phase: 'running', done: 2, total: 400 })
    expect(announced()).toBe(first)
    await push(DONE)
    expect(announced()).toContain('2 summaries written.')
  })

  it('announces what the count found', async () => {
    await push(READY)
    expect(announced()).toContain('2 sessions to import')
  })
})

describe('the import strip for a keyboard', () => {
  it('keeps the focus on itself as its buttons change, on the one that writes nothing', async () => {
    const open = wrapper.find('button').element
    open.focus()
    await push({ phase: 'scanning', done: 0, total: 0 })
    expect(focused()).toBe('Cancel')
    await push(READY)
    expect(focused()).toBe('Cancel')
    await push({ phase: 'running', done: 0, total: 2 })
    expect(focused()).toBe('Stop')
    await push(DONE)
    expect(focused()).toBe('Close')
  })

  it('takes no focus it did not have', async () => {
    await push(READY)
    await push(DONE)
    expect(document.activeElement).toBe(document.body)
  })
})
