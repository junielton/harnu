// @vitest-environment jsdom
/**
 * T545 D5 (plan Task 11, D-6, Review Focus 4): the config tab follows the client. One client: the
 * Claude config pane as before. Two: a chip per client, and Copilot's own typed rows with `hooks`
 * only in the read-only raw block. Outside its tested range, Copilot's pane edits nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import ClaudeConfigPane from '../src/renderer/src/components/ClaudeConfigPane.vue'
import en from '../src/renderer/src/i18n/en.json'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import type { ClientInfo } from '../src/shared/agent-adapter'
import { claudeClientInfoForTests, copilotClientInfoForTests } from './helpers/client-infos'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
const COPILOT_FILE = '/scratch/copilot/settings.json'

let api: Record<string, ReturnType<typeof vi.fn>>
let clientsChanged: (() => void) | null = null
function stubApi(infos: ClientInfo[], copilotReadOnly = false): void {
  api = {
    clientsList: vi.fn().mockResolvedValue(infos),
    onClientsChanged: vi.fn((cb: () => void) => {
      clientsChanged = cb
      return () => {}
    }),
    claudeSettingsRead: vi.fn().mockResolvedValue({
      path: '/home/user/.claude/settings.json',
      settings: { model: 'opus' },
      exists: true,
      corrupt: false
    }),
    claudeSettingsPatch: vi.fn().mockResolvedValue({ ok: true }),
    clientSettingsRead: vi.fn().mockResolvedValue({
      path: COPILOT_FILE,
      settings: { theme: 'dim', hooks: { preToolUse: [] } },
      exists: true,
      corrupt: false,
      readOnly: copilotReadOnly
    }),
    clientSettingsPatch: vi.fn().mockResolvedValue({ ok: true })
  }
  ;(globalThis as unknown as { window: Window }).window.api = api as unknown as Window['api']
}

let wrappers: VueWrapper[] = []
async function mountPane(infos: ClientInfo[], copilotReadOnly = false): Promise<VueWrapper> {
  stubApi(infos, copilotReadOnly)
  await useClientsStore().load()
  const w = mount(ClaudeConfigPane, { global: { plugins: [i18n] } })
  wrappers.push(w)
  await flushPromises()
  return w
}
const chips = (w: VueWrapper) => w.findAll('[data-test="client-chips"] [role="radio"]')
async function chooseCopilot(w: VueWrapper): Promise<void> {
  await chips(w)[1].trigger('click')
  await flushPromises()
}

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => {
  for (const w of wrappers) w.unmount()
  wrappers = []
})

describe('the config tab follows the client', () => {
  it("with one client, shows Claude's pane and no chips", async () => {
    const off = { ...copilotClientInfoForTests(), enabled: false, enabledAfterRestart: false }
    const w = await mountPane([claudeClientInfoForTests(), off])
    expect(w.find('[data-test="client-chips"]').exists()).toBe(false)
    expect(w.text()).toContain('/home/user/.claude/settings.json')
    expect(api.clientSettingsRead).not.toHaveBeenCalled()
  })

  it('a file with only a status line backup key shows no managed note (review of #528)', async () => {
    const pane = async (settings: Record<string, unknown>): Promise<string> => {
      stubApi([claudeClientInfoForTests()])
      api.claudeSettingsRead.mockResolvedValue({
        path: '/s',
        settings,
        exists: true,
        corrupt: false
      })
      await useClientsStore().load()
      const w = mount(ClaudeConfigPane, { global: { plugins: [i18n] } })
      wrappers.push(w)
      await flushPromises()
      return w.text()
    }
    expect(await pane({ statusLine_harnu: {} })).not.toContain(en.claudeConfig.managedNote)
    expect(await pane({ hooks: {} })).toContain(en.claudeConfig.managedNote)
  })

  it("with two, Copilot's chip shows its own rows and keeps hooks read-only", async () => {
    const w = await mountPane([claudeClientInfoForTests(), copilotClientInfoForTests()])
    expect(chips(w).map((c) => c.text())).toEqual(['Claude Code', 'Copilot CLI Experimental'])
    await chooseCopilot(w)
    expect(api.clientSettingsRead).toHaveBeenCalledWith('copilot')
    expect(w.text()).toContain(COPILOT_FILE)
    expect(w.text()).toContain('Theme')
    expect(w.text()).toContain('Default permission mode')
    expect(w.text()).not.toContain('Cleanup period')
    expect(w.find('pre').text()).toContain('preToolUse')
  })

  it('a select with no value and no default shows only its own options', async () => {
    const w = await mountPane([claudeClientInfoForTests(), copilotClientInfoForTests()])
    await chooseCopilot(w)
    const pills = w.findAll('[aria-label="Reasoning effort"] [role="radio"]').map((p) => p.text())
    expect(pills).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  })

  it("saves Copilot's edit through its own patch call", async () => {
    const w = await mountPane([claudeClientInfoForTests(), copilotClientInfoForTests()])
    await chooseCopilot(w)
    await w.find('[aria-label="Beep"]').trigger('click')
    await (w.vm as unknown as { save: () => Promise<void> }).save()
    expect(api.clientSettingsPatch).toHaveBeenCalledWith('copilot', {
      set: { beep: true },
      unset: []
    })
    expect(api.claudeSettingsPatch).not.toHaveBeenCalled()
  })

  it('outside the tested range, shows the line and offers no edit', async () => {
    const w = await mountPane(
      [claudeClientInfoForTests(), copilotClientInfoForTests('9.0.0')],
      true
    )
    await chooseCopilot(w)
    expect(w.find('[data-test="out-of-range"]').text()).toMatch(
      /^Copilot CLI 9\.0\.0, tested up to [\d.]+\. Read only until Harnu is updated\.$/
    )
    const controls = w.findAll('input, button[role="switch"], [role="radio"]')
    const editable = controls.filter(
      (c) =>
        !(c.element as HTMLInputElement).disabled &&
        !c.element.closest('[data-test="client-chips"]')
    )
    expect(editable).toEqual([])
  })
})

describe('review fixes on #558', () => {
  it('shows a checking line before the probe lands, then becomes editable once it does', async () => {
    const unprobed = { ...copilotClientInfoForTests(), manifest: null }
    const w = await mountPane([claudeClientInfoForTests(), unprobed], true)
    await chooseCopilot(w)
    expect(w.find('[data-test="checking-version"]').exists()).toBe(true)
    expect(w.find('[data-test="out-of-range"]').exists()).toBe(false)
    expect((w.find('[aria-label="Beep"]').element as HTMLButtonElement).disabled).toBe(true)

    api.clientsList.mockResolvedValue([claudeClientInfoForTests(), copilotClientInfoForTests()])
    api.clientSettingsRead.mockResolvedValue({
      path: COPILOT_FILE,
      settings: { theme: 'dim' },
      exists: true,
      corrupt: false,
      readOnly: false
    })
    clientsChanged!()
    await flushPromises()
    expect(w.find('[data-test="checking-version"]').exists()).toBe(false)
    expect((w.find('[aria-label="Beep"]').element as HTMLButtonElement).disabled).toBe(false)
  })

  it('tints allow-all as danger, like the launch form', async () => {
    const w = await mountPane([claudeClientInfoForTests(), copilotClientInfoForTests()])
    await chooseCopilot(w)
    const pill = w
      .findAll('[aria-label="Default permission mode"] [role="radio"]')
      .find((p) => p.text() === 'allow-all')!
    await pill.trigger('click')
    expect(pill.classes()).toContain('text-red')
  })

  it('locks the other chip while the pane holds unsaved edits', async () => {
    const w = await mountPane([claudeClientInfoForTests(), copilotClientInfoForTests()])
    expect((chips(w)[1].element as HTMLButtonElement).disabled).toBe(false)
    await w.find('button[role="switch"]').trigger('click')
    expect((chips(w)[1].element as HTMLButtonElement).disabled).toBe(true)
    expect((chips(w)[0].element as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('an unknown version (verification of E7)', () => {
  it.each([
    ['not-installed', 'is not found'],
    ['unreadable', 'cannot read']
  ])('says why the file is read only: %s', async (versionUnknown, words) => {
    stubApi([claudeClientInfoForTests(), copilotClientInfoForTests()], true)
    api.clientSettingsRead.mockResolvedValue({
      path: COPILOT_FILE,
      settings: {},
      exists: true,
      corrupt: false,
      readOnly: true,
      versionUnknown
    })
    await useClientsStore().load()
    const w = mount(ClaudeConfigPane, { global: { plugins: [i18n] } })
    wrappers.push(w)
    await flushPromises()
    await chooseCopilot(w)
    const line = w.find('[data-test="version-unknown"]')
    expect(line.text()).toContain(words)
    expect(line.text()).not.toContain('?')
    expect(w.find('[data-test="out-of-range"]').exists()).toBe(false)
    expect((w.find('[aria-label="Beep"]').element as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('a long choice list (verification of E7)', () => {
  it('lets the control drop under its label and wrap, instead of squeezing the label out', async () => {
    const w = await mountPane([claudeClientInfoForTests(), copilotClientInfoForTests()])
    await chooseCopilot(w)
    const group = w.find('[role="radiogroup"][aria-label="Default permission mode"]').element
    const control = group.parentElement!.parentElement!
    const row = control.parentElement!
    expect(row.classList.contains('flex-wrap')).toBe(true)
    expect(control.classList.contains('shrink-0')).toBe(false)
    expect(control.classList.contains('min-w-0')).toBe(true)
    // The label keeps a width of its own to wrap against.
    expect((row.firstElementChild as HTMLElement).style.flexBasis).toBe('220px')
    expect(control.querySelector('button[title]')!.classList.contains('shrink-0')).toBe(true)
  })
})

describe('configurableClients', () => {
  it('counts enabled clients that declare a config file, Claude first', async () => {
    const { configurableClients } = await import('../src/renderer/src/lib/client-choice')
    const claude = claudeClientInfoForTests()
    const copilot = copilotClientInfoForTests()
    expect(configurableClients([copilot, claude]).map((c) => c.provider)).toEqual([
      claude.provider,
      'copilot'
    ])
    expect(configurableClients([claude, { ...copilot, enabled: false }])).toHaveLength(1)
    const noConfig = { ...copilot, settings: { launch: copilot.settings!.launch, config: null } }
    expect(configurableClients([claude, noConfig])).toHaveLength(1)
  })
})
