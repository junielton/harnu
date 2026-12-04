// @vitest-environment jsdom
/**
 * T3 — a preview tab in the strip (design.md §6 "Preview tabs"): its title is italic, its tooltip says what a preview
 * is, and a double click on it keeps it open as a normal tab.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import { createLayout, openPreviewTab, openTab } from '../src/renderer/src/lib/tab-layout'
import { useTabsStore } from '../src/renderer/src/stores/tabs'

const FOLDER = '/work/example-web'
const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
let w: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = {
    tabLayoutsSet: vi.fn(),
    browserDrag: vi.fn(),
    githubPullsUrl: vi.fn().mockResolvedValue(null)
  }
})

afterEach(() => {
  w?.unmount()
  w = null
})

function mountStrip(): void {
  const tabs = useTabsStore()
  tabs.layouts[FOLDER] = openPreviewTab(
    openTab(createLayout(), { kind: 'file', target: `${FOLDER}/a.md` }),
    { kind: 'file', target: `${FOLDER}/b.md` }
  )
  const layout = tabs.layouts[FOLDER]!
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
}

describe('a preview tab in the strip', () => {
  it('draws only the preview tab italic, with the preview hint in its tooltip', () => {
    mountStrip()
    const preview = w!.get('[data-tab-preview]')
    expect(preview.get('[data-tab-title]').classes()).toContain('italic')
    expect(preview.attributes('title')).toContain(en.tabs.previewHint)
    expect(w!.findAll('[data-tab-preview]')).toHaveLength(1)
    expect(w!.findAll('[data-tab-title].italic')).toHaveLength(1)
  })

  it('a double click on its title keeps it open', async () => {
    mountStrip()
    const id = w!.get('[data-tab-preview]').attributes('data-tab-id')!
    await w!.get('[data-tab-preview] [data-tab-title]').trigger('dblclick')
    await nextTick()
    expect(useTabsStore().layouts[FOLDER]!.tabs[id]!.preview).toBeUndefined()
  })

  it('a double click elsewhere on the tab keeps it open too', async () => {
    mountStrip()
    const id = w!.get('[data-tab-preview]').attributes('data-tab-id')!
    await w!.get('[data-tab-preview] [data-tab-glyph]').trigger('dblclick')
    expect(useTabsStore().layouts[FOLDER]!.tabs[id]!.preview).toBeUndefined()
  })
})
