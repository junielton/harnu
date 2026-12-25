// @vitest-environment jsdom
/**
 * Automations P8 S-7: with no folder in the sidebar, a file a bot's screen opened is on the screen, not behind
 * "Welcome to Harnu". Nothing else of the first start changes.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import App from '../../src/renderer/src/App.vue'
import Onboarding from '../../src/renderer/src/components/Onboarding.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { useHelpersStore } from '../../src/renderer/src/stores/helpers'
import { useSessionsStore } from '../../src/renderer/src/stores/sessions'

const HOME = '/home/me/Harnu/bots/ada'
let app: VueWrapper | null = null
const welcome = (): boolean => app!.findComponent(Onboarding).exists()

beforeEach(async () => {
  const known: Record<string, unknown> = {
    foldersLoad: async () => [],
    userProjectsList: async () => ({ projects: [], hiddenPaths: [] }),
    orchestratorListArmed: async () => [],
    getPathForFile: () => null,
    claudeChangelogGet: async () => ({ releases: [], lastReadVersion: '', firstRun: false })
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(known, {
    get: (target, key: string) =>
      key in target ? target[key] : key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
  })
  localStorage.clear()
  setActivePinia(createPinia())
  app = mount(App, { shallow: true, global: { plugins: [i18n] } })
  await useSessionsStore().init()
  await flushPromises()
})
afterEach(() => app?.unmount())

it('the first start shows the Welcome screen, also with a folder chosen that has nothing open', async () => {
  expect(welcome()).toBe(true)
  useSessionsStore().selectFolder(HOME)
  await flushPromises()
  expect(welcome()).toBe(true)
})

it('a file that was opened is not hidden behind it, and closing the file brings it back', async () => {
  useSessionsStore().selectFolder(HOME)
  const pane = useHelpersStore().addMarkdownHelper(HOME, `${HOME}/bot.md`, HOME)
  await vi.waitFor(() => expect(welcome()).toBe(false))
  expect(pane).toBeTruthy()
  useHelpersStore().closeHelperById(HOME, String(pane))
  await vi.waitFor(() => expect(welcome()).toBe(true))
})
