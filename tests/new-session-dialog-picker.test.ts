// @vitest-environment jsdom
/**
 * T545 D4 (spec §5.14, design.md §6 "New session dialog" → "Run with"): the client picker. With one
 * enabled client the dialog is exactly as before; with two it shows a chip per client, preselected
 * per `preselectClient`, and starts the chosen client with only the launch options it declares.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import ClientMenu from '../src/renderer/src/components/ClientMenu.vue'
import NewSessionDialog from '../src/renderer/src/components/NewSessionDialog.vue'
import en from '../src/renderer/src/i18n/en.json'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import { LAST_CLIENT_KEY } from '../src/renderer/src/lib/client-choice'
import type { ClientInfo } from '../src/shared/agent-adapter'
import {
  claudeClientInfoForTests,
  codexClientInfoForTests,
  copilotClientInfoForTests
} from './helpers/client-infos'

const FOLDER = '/work/example-web'
const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const CLAUDE: ClientInfo = claudeClientInfoForTests()
const COPILOT: ClientInfo = copilotClientInfoForTests()

let folderConfig: Record<string, unknown> = {}
let saved: Record<string, unknown> = {}
function stubApi(infos: ClientInfo[]): void {
  ;(globalThis as unknown as { window: Window }).window.api = {
    clientsList: vi.fn().mockResolvedValue(infos),
    onClientsChanged: vi.fn().mockReturnValue(() => {}),
    clientsProbe: vi.fn().mockResolvedValue(undefined),
    claudeConfigGetResolved: vi.fn().mockResolvedValue({}),
    claudeConfigGetFolder: vi.fn().mockImplementation(async () => folderConfig),
    claudeConfigGetGlobal: vi.fn().mockResolvedValue({}),
    claudeConfigListEndpoints: vi.fn().mockResolvedValue([]),
    clientBootGetResolved: vi.fn().mockImplementation(async () => saved)
  } as unknown as Window['api']
}

let wrappers: VueWrapper[] = []
async function open(infos: ClientInfo[]): Promise<VueWrapper> {
  stubApi(infos)
  await useClientsStore().load()
  const w = mount(NewSessionDialog, { global: { plugins: [i18n], stubs: { Teleport: true } } })
  wrappers.push(w)
  const ui = useUiStore()
  ui.newSessionPath = FOLDER
  ui.dialog = 'newSession'
  await flushPromises()
  return w
}

const chip = (w: VueWrapper, label: string) =>
  w.findAll('[data-test="client-picker"] [role="radio"]').find((b) => b.text().startsWith(label))
const checked = (w: VueWrapper) =>
  w
    .findAll('[data-test="client-picker"] [role="radio"]')
    .filter((b) => b.attributes('aria-checked') === 'true')
    .map((b) => b.text())

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  folderConfig = {}
  saved = { addDirs: ['/saved'] }
})
afterEach(() => {
  for (const w of wrappers) w.unmount()
  wrappers = []
})

describe('NewSessionDialog: Run with', () => {
  it('with only Claude enabled, there is no Run with row and Start is unchanged', async () => {
    const w = await open([CLAUDE, { ...COPILOT, enabled: false, enabledAfterRestart: false }])
    expect(w.find('[data-test="client-picker"]').exists()).toBe(false)
    expect(w.text()).toContain('Start a new Claude session in example-web.')
    const sessions = useSessionsStore()
    const spy = vi.spyOn(sessions, 'createNewSession').mockReturnValue(null)
    await w.get('footer button:last-child').trigger('click')
    await flushPromises()
    expect(spy).toHaveBeenCalledWith(FOLDER, {})
  })

  it('with two enabled, shows a chip per client and preselects the last-used one', async () => {
    localStorage.setItem(LAST_CLIENT_KEY, JSON.stringify({ [FOLDER]: 'copilot' }))
    const w = await open([CLAUDE, COPILOT])
    expect(chip(w, 'Claude Code')).toBeTruthy()
    expect(chip(w, 'Copilot CLI')!.text()).toContain('Experimental')
    expect(checked(w)).toEqual([expect.stringContaining('Copilot CLI')])
    expect(w.text()).toContain('Start a new Copilot CLI session in example-web.')
  })

  it("with no last-used client, preselects the folder's default client", async () => {
    folderConfig = { client: 'copilot' }
    const w = await open([CLAUDE, COPILOT])
    expect(checked(w)).toEqual([expect.stringContaining('Copilot CLI')])
  })

  it("Copilot's chip says what it lacks; Claude's says nothing", async () => {
    const w = await open([CLAUDE, COPILOT])
    expect(chip(w, 'Copilot CLI')!.attributes('title')).toMatch(/^Not available: .*Fork/)
    expect(chip(w, 'Claude Code')!.attributes('title')).toBeUndefined()
  })

  describe('a saved Bypass of Codex is seen before the session starts (T545 F8)', () => {
    const CODEX = codexClientInfoForTests()
    const risk = (w: VueWrapper) => w.findAll('[data-test="launch-risk"]')
    const chosen = async (infos = [CLAUDE, CODEX], name = 'Codex CLI') => {
      const w = await open(infos)
      await chip(w, name)!.trigger('click')
      await flushPromises()
      return w
    }

    it('without opening Advanced, and once when it is open', async () => {
      saved = { posture: 'bypass' }
      const w = await chosen()
      expect(w.find('[data-test="client-launch"]').exists()).toBe(false)
      expect(risk(w).map((r) => r.text())).toEqual([
        'Bypass: Codex CLI runs every command without asking and without a sandbox.'
      ])
      await w.get('[data-test="new-session-advanced"]').trigger('click')
      expect(risk(w)).toHaveLength(1)
    })

    it('also before Codex was probed, when its posture row is not there yet', async () => {
      saved = { posture: 'bypass' }
      const manifest = { ...CODEX.manifest!, launch: { ...CODEX.manifest!.launch, postures: [] } }
      const w = await chosen([CLAUDE, { ...CODEX, manifest }])
      expect(risk(w)).toHaveLength(1)
      await w.get('[data-test="new-session-advanced"]').trigger('click')
      expect(w.get('[data-test="client-launch"]').text()).not.toContain('Posture')
      expect(risk(w)).toHaveLength(1)
    })

    it('not for another posture, nor for the other clients', async () => {
      saved = { posture: 'read-only' }
      expect(risk(await chosen())).toEqual([])
      saved = { posture: 'bypass' }
      expect(risk(await chosen([CLAUDE, COPILOT], 'Copilot CLI'))).toEqual([])
      expect(risk(await open([CLAUDE, CODEX]))).toEqual([])
    })
  })

  describe('Codex’s Read only says what a saved answer still lets through (T545 F8)', () => {
    const LINE = en.sessionLimits.readOnlyRules
    const notes = (w: VueWrapper) => w.findAll('[data-test="launch-note"]').map((n) => n.text())
    const codex = async () => {
      const w = await open([CLAUDE, codexClientInfoForTests()])
      await chip(w, 'Codex CLI')!.trigger('click')
      await flushPromises()
      return w
    }

    it('a saved one, without opening Advanced, and once when it is open', async () => {
      saved = { posture: 'read-only' }
      const w = await codex()
      expect(notes(w)).toEqual([LINE])
      await w.get('[data-test="new-session-advanced"]').trigger('click')
      expect(notes(w)).toEqual([LINE])
    })

    it('one chosen here, as long as it is chosen', async () => {
      const w = await codex()
      expect(notes(w)).toEqual([])
      await w.get('[data-test="new-session-advanced"]').trigger('click')
      const pick = (label: string) =>
        w
          .findAll('[data-test="client-launch"] [role="radio"]')
          .find((b) => b.text() === label)!
          .trigger('click')
      await pick('Read only')
      expect(notes(w)).toEqual([LINE])
      await pick('Ask')
      expect(notes(w)).toEqual([])
    })
  })

  it('choosing Copilot shows its own launch form, no Claude-only row, and starts it on Copilot', async () => {
    const w = await open([CLAUDE, COPILOT])
    await chip(w, 'Copilot CLI')!.trigger('click')
    await w.get('[data-test="new-session-advanced"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="claude-boot-form"]').exists()).toBe(false)
    // Re-query after every change: the Teleport stub re-renders the dialog body.
    const launch = () => w.get('[data-test="client-launch"]')
    const text = launch().text()
    const f = en.clientLaunch.copilot.fields
    for (const label of [
      f.model.label,
      f.effort.label,
      f.posture.label,
      f.addDirs.label,
      f.extraArgs.label
    ])
      expect(text).toContain(label)
    for (const claudeOnly of [
      en.claudeBoot.fields.chrome.label,
      en.claudeBoot.fields.ide.label,
      en.claudeBoot.provider.label
    ])
      expect(text).not.toContain(claudeOnly)
    // The saved folder defaults show as inherited.
    expect(
      launch()
        .findAll('textarea')
        .some((t) => (t.attributes('placeholder') ?? '').includes('/saved'))
    ).toBe(true)
    const rowOf = (label: string) =>
      launch()
        .findAll('div')
        .filter((d) => d.find('label').exists() && d.get('label').text() === label)
        .at(-1)!
    // A select row is a SegmentedControl named after its row.
    const radios = (label: string) => launch().findAll(`[aria-label="${label}"] [role="radio"]`)
    expect(radios(f.posture.label).map((b) => b.text())).toEqual([
      'Inherit',
      'Ask',
      'Plan',
      'Bypass'
    ])
    await rowOf(f.model.label).get('input').setValue('gpt-5.2')
    await radios(f.effort.label)
      .find((b) => b.text() === 'high')!
      .trigger('click')
    await radios(f.posture.label)
      .find((b) => b.text() === 'Plan')!
      .trigger('click')
    const sessions = useSessionsStore()
    const spy = vi.spyOn(sessions, 'createNewSession').mockReturnValue(null)
    await w.get('footer button:last-child').trigger('click')
    await flushPromises()
    expect(spy).toHaveBeenCalledWith(FOLDER, undefined, undefined, {
      provider: 'copilot',
      options: { model: 'gpt-5.2', effort: 'high', posture: 'plan' }
    })
    expect(JSON.parse(localStorage.getItem(LAST_CLIENT_KEY)!)).toEqual({ [FOLDER]: 'copilot' })
  })

  it('moves off a preselected client whose probe then says it is not installed', async () => {
    const w = await open([CLAUDE, COPILOT])
    expect(checked(w)).toEqual(['Claude Code'])
    useClientsStore().infos = [{ ...CLAUDE, installed: false, cliVersion: null }, COPILOT]
    await flushPromises()
    expect(checked(w)).toEqual(['Copilot CLI Experimental'])
  })

  it('a client that is enabled but not installed cannot be picked', async () => {
    const w = await open([CLAUDE, { ...COPILOT, installed: false, cliVersion: null }])
    expect(chip(w, 'Copilot CLI')!.attributes('disabled')).toBeDefined()
  })
})

describe('the client menu', () => {
  it('the + opens the menu: an installed client, and one to install with its command', async () => {
    const w = await open([CLAUDE, { ...COPILOT, installed: false, cliVersion: null }])
    const plus = w.get('[data-test="client-menu-open"]')
    expect(plus.attributes('title')).toBe('Add a client')
    expect(plus.attributes('aria-label')).toBe('Add a client')
    await plus.trigger('click')
    await flushPromises()
    const menu = w.get('[data-test="client-menu"]')
    const installed = menu.get('[data-group="installed"]')
    expect(installed.text()).toContain('Claude Code')
    const missing = menu.get('[data-group="not-installed"]')
    expect(missing.text()).toContain('Copilot CLI')
    expect(missing.text()).toContain('npm install -g @github/copilot')
    const copy = missing.get('[data-test="copy-install"]')
    expect(copy.attributes('title')).toBe('Copy install command')
    expect(copy.attributes('aria-label')).toBe('Copy install command')
  })
})

// BUG-43: a client that does not run on this system is never offered, and the menu says why.
describe('a client that does not run on this system yet', () => {
  it('has no chip, is not preselected, and closes the menu with the reason', async () => {
    localStorage.setItem(LAST_CLIENT_KEY, JSON.stringify({ [FOLDER]: 'codex' }))
    const codex = {
      ...codexClientInfoForTests(),
      unsupportedHere: 'Windows',
      enabled: false,
      enabledAfterRestart: false,
      installed: null,
      cliVersion: null
    }
    const w = await open([CLAUDE, COPILOT, codex])
    expect(chip(w, 'Codex CLI')).toBeUndefined()
    expect(checked(w)).toEqual(['Claude Code'])
    await w.get('[data-test="client-menu-open"]').trigger('click')
    await flushPromises()
    const menu = w.get('[data-test="client-menu"]')
    expect(menu.find('[data-group="checking"]').exists()).toBe(false)
    const group = menu.get('[data-group="unsupported"]')
    expect(group.text()).toContain('Codex CLI does not run on Windows yet.')
    expect(group.find('button').exists()).toBe(false)
    // It is part of no group above it.
    expect(group.element.previousElementSibling?.getAttribute('aria-hidden')).toBe('true')
  })

  it('has no separator above it when nothing is', async () => {
    const menu = mount(ClientMenu, {
      props: {
        clients: [{ ...codexClientInfoForTests(), unsupportedHere: 'Windows' }],
        anchor: document.createElement('button')
      },
      global: { plugins: [i18n], stubs: { teleport: true } }
    })
    expect(menu.find('[data-group="unsupported"]').exists()).toBe(true)
    expect(menu.find('[aria-hidden="true"][style*="height: 1px"]').exists()).toBe(false)
    menu.unmount()
  })
})
