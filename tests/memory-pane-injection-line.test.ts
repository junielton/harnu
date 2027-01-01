// @vitest-environment jsdom
/** Memory U2, design.md §6 — Memory pane: the line above the hot note, mounted for real. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import type { AnyHelperPane } from '../src/renderer/src/stores/helpers'

const FOLDER = '/work/example-web'

let enabled: boolean
let pinia: Pinia
let pane: VueWrapper | null = null

beforeEach(() => {
  enabled = true
  const api: Record<string, unknown> = {
    memoryRead: async () => ({
      ok: true,
      data: { exists: true, hot: '# Where we left off\n', decisions: null, timeline: [] }
    }),
    memoryHandoffInjectionGet: async () => ({ ok: true, enabled }),
    memoryLastInjection: async () => ({
      ok: true,
      last: {
        at: '2026-12-23T10:42:00.000Z',
        sessionId: '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c',
        source: 'startup',
        chars: 712,
        branch: 'main',
        snapshot: true,
        promptChars: 0
      }
    }),
    hooksStatus: async () => ({ enabled: true, injectPerSession: true })
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t, p: string) {
      return p in t ? t[p] : () => () => {}
    }
  })
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(() => {
  pane?.unmount()
  i18n.global.locale.value = 'en'
})

async function line(): Promise<string> {
  pane = mount(MemoryPane, {
    props: {
      pane: { id: 'h-memory', type: 'memory', folder: FOLDER } as AnyHelperPane,
      worktreePath: FOLDER
    },
    global: { plugins: [pinia, i18n] }
  })
  await flushPromises()
  return pane.get('[data-testid="memory-injection-line"]').text()
}

describe('the injection line', () => {
  it('says what a session was last given', async () => {
    const text = await line()
    for (const part of ['Last injected', 'startup', '712 chars', 'session 7d2ce4e5', 'branch main'])
      expect(text).toContain(part)
  })

  // The line has its own button, so it sends nobody to a menu.
  it('says the note is not given and names no menu, in both languages', async () => {
    enabled = false
    for (const [locale, messages] of [
      ['en', en],
      ['pt-BR', ptBR]
    ] as const) {
      i18n.global.locale.value = locale
      const text = await line()
      expect(text).toContain(messages.memoryPane.injection.notGiven)
      expect(text).toContain(messages.memoryPane.turnOn)
      expect(text).not.toContain(messages.folderMenu.folderSettings)
      pane?.unmount()
    }
  })
})
