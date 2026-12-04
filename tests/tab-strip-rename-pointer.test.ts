// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import { createLayout, openTab } from '../src/renderer/src/lib/tab-layout'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { tabDrag } from '../src/renderer/src/composables/useTabDrag'
import type { Folder, Session } from '../src/renderer/src/stores/sessions'

/**
 * Tabs shell S-11: while a tab's title is being renamed, the field is a text field. Drag-selecting its text never
 * starts a tab drag, and a middle click in it (the X selection paste on Linux) never closes the tab.
 */

const ID = 'aaaa0000-0000-4000-8000-0000000000b1'
const FOLDER = '/work/example-web'
const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

function session(): Session {
  return {
    sessionId: ID,
    fullPath: `${FOLDER}/${ID}.jsonl`,
    fileMtime: 1,
    firstPrompt: 'a prompt',
    summary: 'Old name',
    messageCount: 1,
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-01T00:00:00.000Z',
    gitBranch: '',
    projectPath: FOLDER,
    isSidechain: false,
    status: 'idle',
    resumable: true,
    bridged: false
  } as Session
}

let w: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = {
    tabLayoutsSet: vi.fn(),
    browserDrag: vi.fn(),
    githubPullsUrl: vi.fn().mockResolvedValue(null)
  }
  const store = useSessionsStore()
  store.folders.splice(0, store.folders.length, {
    path: FOLDER,
    alias: 'example-web',
    gitBranch: '',
    sessions: [session()],
    expanded: true,
    pinned: true
  } as Folder)
  store.select(ID)
})

afterEach(() => {
  w?.unmount()
  w = null
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
})

async function renaming(): Promise<HTMLElement> {
  const layout = openTab(createLayout(), { kind: 'session', target: ID })
  useTabsStore().layouts[FOLDER] = layout
  w = mount(TabStrip, {
    props: {
      group: layout.groups['g-1']!,
      tabs: layout.tabs,
      layout,
      folder: FOLDER,
      active: true
    },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await w.get('[data-tab-title]').trigger('dblclick')
  await nextTick()
  return w.get('[data-tab-title][contenteditable="true"]').element as HTMLElement
}

function pointer(type: string, x: number, buttons: number, button = 0): MouseEvent {
  const ev = new MouseEvent(type, { clientX: x, clientY: 10, buttons, button, bubbles: true })
  Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
  Object.defineProperty(ev, 'pointerId', { value: 1 })
  return ev
}

describe('the rename field of a tab', () => {
  it('drag-selecting its text never starts a tab drag', async () => {
    const field = await renaming()
    field.dispatchEvent(pointer('pointerdown', 20, 1))
    window.dispatchEvent(pointer('mousemove', 60, 1))
    await nextTick()
    expect(tabDrag.value).toBeNull()
  })

  it('a middle click in it never closes the tab', async () => {
    const field = await renaming()
    field.dispatchEvent(pointer('auxclick', 20, 0, 1))
    await nextTick()
    expect(w!.emitted('close')).toBeUndefined()
  })

  it('a middle click elsewhere on the tab still closes it', async () => {
    await renaming()
    w!.get('[data-tab-glyph]').element.dispatchEvent(pointer('auxclick', 5, 0, 1))
    await nextTick()
    expect(w!.emitted('close')?.length).toBe(1)
  })
})
