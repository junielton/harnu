// @vitest-environment jsdom
/** O6: the folder menu's switch, and the Memory pane's line saying capture is off. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import FolderMenu from '../src/renderer/src/components/FolderMenu.vue'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { AnyHelperPane } from '../src/renderer/src/stores/helpers'

const FOLDER = '/work/example-web'

let enabled: boolean
let pinia: Pinia
let wrapper: VueWrapper | null = null
const set = vi.fn(async (_folder: string, next: boolean) => {
  enabled = next
  return { ok: true, enabled: next }
})

beforeEach(() => {
  enabled = true
  set.mockClear()
  const api: Record<string, unknown> = {
    memorySessionDigestsGet: async () => ({ ok: true, enabled }),
    memorySessionDigestsSet: set,
    memoryHandoffInjectionGet: async () => ({ ok: true, enabled: true }),
    memoryLastInjection: async () => ({ ok: true, last: null }),
    hooksStatus: async () => ({ enabled: true, injectPerSession: true }),
    memoryRead: async () => ({
      ok: true,
      data: { exists: true, hot: '# Where we left off\n', decisions: null, timeline: [] }
    })
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, p: string) => t[p] ?? vi.fn(async () => undefined)
  })
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  i18n.global.locale.value = 'en'
  document.body.innerHTML = ''
})

/** Opens the folder menu, its Folder settings flyout, and returns the switch's row. */
async function row(): Promise<HTMLElement> {
  wrapper ??= mount(FolderMenu, { attachTo: document.body, global: { plugins: [pinia, i18n] } })
  useUiStore().openFolderMenu({ projectPath: FOLDER, x: 10, y: 10 } as never)
  await flushPromises()
  document
    .querySelector<HTMLElement>('[role="menu"] > [data-menu-item="folder-settings"]')!
    .dispatchEvent(new MouseEvent('mouseenter'))
  await flushPromises()
  return document.querySelector<HTMLElement>('[data-menu-item="session-digests"]')!
}
const text = (el: HTMLElement, sel: string): string => el.querySelector(sel)!.textContent!.trim()

describe('the folder menu switch', () => {
  it('sits next to the handoff switch, says its action and shows the state', async () => {
    const off = await row()
    expect((off.previousElementSibling as HTMLElement).dataset.menuItem).toBe('handoff-injection')
    expect(text(off, '.flex-1')).toBe(en.folderMenu.sessionDigestsOff)
    expect(text(off, '[data-menu-state]')).toBe(en.folderMenu.stateOn)

    off.click()
    await flushPromises()
    expect(set).toHaveBeenCalledWith(FOLDER, false)

    const on = await row()
    expect(text(on, '.flex-1')).toBe(en.folderMenu.sessionDigestsOn)
    expect(text(on, '[data-menu-state]')).toBe(en.folderMenu.stateOff)
  })

  it('says both in Portuguese', async () => {
    i18n.global.locale.value = 'pt-BR'
    const el = await row()
    expect(text(el, '.flex-1')).toBe(ptBR.folderMenu.sessionDigestsOff)
    expect(text(el, '[data-menu-state]')).toBe(ptBR.folderMenu.stateOn)
  })
})

describe('the Memory pane line', () => {
  async function line(): Promise<string> {
    wrapper = mount(MemoryPane, {
      props: {
        pane: { id: 'h-memory', type: 'memory', folder: FOLDER } as AnyHelperPane,
        worktreePath: FOLDER
      },
      global: { plugins: [pinia, i18n] }
    })
    await flushPromises()
    return wrapper.get('[data-testid="memory-injection-line"]').text()
  }

  it('says digests are off and offers to turn them on, naming no menu', async () => {
    enabled = false
    const said = await line()
    expect(said).toContain(en.memoryPane.empty.off)
    expect(said).toContain(en.memoryPane.turnOn)
    expect(said).not.toContain(en.folderMenu.folderSettings)
    // Only the summaries are off, so the line goes on to say what a session was last given.
    expect(said).toContain(en.memoryPane.injection.none)
  })

  // With its button beside it the sentence wraps, so it is readable in a narrow pane.
  it('wraps while digests are off, and stays one line while they are on', async () => {
    const classes = async (): Promise<string[]> => {
      await line()
      return wrapper!.get('[data-testid="memory-injection-line"]').classes()
    }
    expect(await classes()).toContain('truncate')
    wrapper!.unmount()
    enabled = false
    const off = await classes()
    expect(off).toContain('break-words')
    expect(off).not.toContain('truncate')
  })

  it('says nothing of it while they are on', async () => {
    expect(await line()).toBe(en.memoryPane.injection.none)
  })
})
