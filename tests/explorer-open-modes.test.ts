// @vitest-environment jsdom
/**
 * T3 — which tab each Explorer entry point asks for (review of PR #446): only a single click in the tree, on the row
 * or its eye, previews; a double click, a search result (File…), its eye and a revealed path open a normal tab. Pinned
 * here so flipping one (File… replacing the preview) fails a test.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import ExplorerPane from '../src/renderer/src/components/ExplorerPane.vue'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { i18n } from '@renderer/i18n'

const ROOT = '/repo/alpha'
const FILE = `${ROOT}/README.md`
const PANE = { id: 'h-exp', type: 'explorer' as const, cwd: ROOT, ratio: 0, root: ROOT }
const entry = { name: 'README.md', path: FILE, isDir: false }

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await flushPromises()
    await nextTick()
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  // jsdom has no layout: the reveal scrolls its row into view.
  Element.prototype.scrollIntoView = vi.fn()
  const api = {
    explorerListDir: vi.fn(async () => ({ entries: [entry] })),
    explorerSearch: vi.fn(async () => ({ entries: [entry] })),
    markdownWrite: vi.fn()
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => () => {})
  })
})

async function mounted(): Promise<VueWrapper> {
  const wrapper = mount(ExplorerPane, {
    props: { pane: { ...PANE }, worktreePath: ROOT },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await settle()
  return wrapper
}

function modes(wrapper: VueWrapper): unknown[] {
  return (wrapper.emitted('openFile') ?? []).map((args) => args[1])
}

const viewLabel = (): string => i18n.global.t('explorerPane.viewFile')

describe('ExplorerPane — the tab each entry point opens', () => {
  it('a single click on a tree row previews; a double click pins', async () => {
    const wrapper = await mounted()
    const row = wrapper.find(`button[title="${FILE}"]`)
    await row.trigger('click')
    await row.trigger('dblclick')
    expect(modes(wrapper)).toEqual(['preview', 'pin'])
  })

  it("a tree row's eye previews; a double click on it pins", async () => {
    const wrapper = await mounted()
    const eye = wrapper.find(`button[aria-label="${viewLabel()}"]`)
    await eye.trigger('click')
    await eye.trigger('dblclick')
    expect(modes(wrapper)).toEqual(['preview', 'pin'])
  })

  it('a search result and its eye open a normal tab', async () => {
    const wrapper = await mounted()
    await wrapper.find('input').setValue('READ')
    await new Promise((r) => setTimeout(r, 200))
    await settle()
    await wrapper.find(`button[title="${FILE}"]`).trigger('click')
    await wrapper.find(`button[aria-label="${viewLabel()}"]`).trigger('click')
    expect(modes(wrapper)).toEqual(['pin', 'pin'])
  })

  it('a revealed path opens a normal tab', async () => {
    const wrapper = await mounted()
    useHelpersStore().explorerRevealRequest = { paneId: PANE.id, path: FILE, nonce: 1 }
    await settle()
    expect(modes(wrapper)).toEqual(['pin'])
  })
})
