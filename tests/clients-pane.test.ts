// @vitest-environment jsdom
/**
 * T545 D4 (design.md §6 Settings dialog → Clients): the clients list with the experimental switch,
 * the restart hint, the Unmanaged list, and the capability matrix.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import ClientsPane from '../src/renderer/src/components/ClientsPane.vue'
import en from '../src/renderer/src/i18n/en.json'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import { setUnmanagedClientsEnabled } from '../src/renderer/src/lib/unmanaged-clients'
import type { ClientInfo } from '../src/shared/agent-adapter'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'
import { COPILOT_MANIFEST_DEFAULTS } from '../src/main/providers/copilot/adapter'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { ANTIGRAVITY_MANIFEST_DEFAULTS } from '../src/main/providers/antigravity/adapter'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const CLAUDE: ClientInfo = {
  provider: 'claude',
  displayName: 'Claude Code',
  installCommand: null,
  resumeCommand: 'claude --resume {id}',
  experimental: false,
  enabled: true,
  enabledAfterRestart: true,
  installed: true,
  cliVersion: '2.1.300',
  hookFile: null,
  unverifiedHere: false,
  unsupportedHere: null,
  manifest: { ...structuredClone(CLAUDE_MANIFEST_DEFAULTS), cliVersion: '2.1.300' }
}
const COPILOT_OFF: ClientInfo = {
  provider: 'copilot',
  displayName: 'Copilot CLI',
  installCommand: 'npm install -g @github/copilot',
  resumeCommand: 'copilot --resume {id}',
  experimental: true,
  enabled: false,
  enabledAfterRestart: false,
  installed: true,
  cliVersion: '1.0.124',
  hookFile: null,
  unverifiedHere: false,
  unsupportedHere: null,
  manifest: { ...structuredClone(COPILOT_MANIFEST_DEFAULTS), cliVersion: '1.0.124' }
}

const CODEX_OFF: ClientInfo = {
  ...COPILOT_OFF,
  provider: 'codex',
  displayName: 'Codex CLI',
  installCommand: 'npm install -g @openai/codex',
  resumeCommand: null,
  cliVersion: '0.180.0',
  manifest: { ...structuredClone(CODEX_MANIFEST_DEFAULTS), cliVersion: '0.180.0' }
}

let list: ClientInfo[] = []
const setEnabled = vi.fn()
function stubApi(): void {
  ;(globalThis as unknown as { window: Window }).window.api = {
    clientsList: vi.fn().mockImplementation(async () => list),
    onClientsChanged: vi.fn().mockReturnValue(() => {}),
    clientsProbe: vi.fn().mockResolvedValue(undefined),
    clientsSetEnabled: setEnabled
  } as unknown as Window['api']
}

let wrappers: VueWrapper[] = []
async function open(): Promise<VueWrapper> {
  stubApi()
  await useClientsStore().load()
  const w = mount(ClientsPane, { global: { plugins: [i18n] } })
  wrappers.push(w)
  await flushPromises()
  return w
}
const row = (w: VueWrapper, provider: string) => w.get(`[data-client-row="${provider}"]`)

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  setUnmanagedClientsEnabled(false)
  setEnabled.mockReset()
  list = [CLAUDE, COPILOT_OFF]
})
afterEach(() => {
  for (const w of wrappers) w.unmount()
  wrappers = []
})

describe('ClientsPane', () => {
  it('lists every client: Claude with no switch, Copilot with its badge and a labelled switch', async () => {
    const w = await open()
    expect(row(w, 'claude').text()).toContain('Claude Code')
    expect(row(w, 'claude').find('[role="switch"]').exists()).toBe(false)
    const copilot = row(w, 'copilot')
    expect(copilot.text()).toContain('Experimental')
    expect(copilot.text()).toContain('1.0.124')
    expect(copilot.get('[role="switch"]').attributes('aria-label')).toBe('Use Copilot CLI')
  })

  it('turning Copilot on saves it and says it applies after a restart', async () => {
    const w = await open()
    expect(w.text()).not.toContain('Applies after you restart Harnu.')
    setEnabled.mockResolvedValueOnce({ ok: true })
    list = [CLAUDE, { ...COPILOT_OFF, enabledAfterRestart: true }]
    await row(w, 'copilot').get('[role="switch"]').trigger('click')
    await flushPromises()
    expect(setEnabled).toHaveBeenCalledWith({ provider: 'copilot', on: true })
    expect(w.text()).toContain('Applies after you restart Harnu.')
  })

  it('a client with no CLI shows its install command to copy', async () => {
    list = [CLAUDE, { ...COPILOT_OFF, installed: false, cliVersion: null }]
    const w = await open()
    const copilot = row(w, 'copilot')
    expect(copilot.text()).toContain('Not installed')
    expect(copilot.text()).toContain('npm install -g @github/copilot')
    expect(copilot.get('[data-test="copy-install"]').attributes('aria-label')).toBe(
      'Copy install command'
    )
  })

  it('checks a client whose CLI was never probed, so its version shows', async () => {
    list = [CLAUDE, { ...COPILOT_OFF, installed: null, cliVersion: null }]
    await open()
    expect(window.api.clientsProbe).toHaveBeenCalledWith({ provider: 'copilot' })
    expect(window.api.clientsProbe).toHaveBeenCalledTimes(1)
  })

  it('checks again a client last seen not installed, so an install shows without a restart', async () => {
    list = [CLAUDE, { ...COPILOT_OFF, installed: false, cliVersion: null }]
    await open()
    expect(window.api.clientsProbe).toHaveBeenCalledWith({ provider: 'copilot' })
  })

  it('says so when the switch could not be saved', async () => {
    const w = await open()
    setEnabled.mockResolvedValueOnce({ ok: false, error: 'WRITE_FAILED' })
    await row(w, 'copilot').get('[role="switch"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-test="save-failed"]').text()).toBe(
      "Couldn't save this. Check that Harnu's settings.json is valid JSON."
    )
    expect(w.text()).not.toContain('Applies after you restart Harnu.')
  })

  // T545 E7: a client that writes a file outside Harnu names it, with its state.
  const HOOKED: ClientInfo = {
    ...COPILOT_OFF,
    enabled: true,
    enabledAfterRestart: true,
    hookFile: { path: '~/.gemini/config/hooks.json', state: 'corrupt' }
  }

  it('names the file Harnu writes and warns when its group is not in place', async () => {
    list = [CLAUDE, HOOKED]
    const w = await open()
    const line = row(w, 'copilot').get('[data-test="hook-file"]')
    expect(line.text()).toBe(
      'Harnu cannot read ~/.gemini/config/hooks.json, so it leaves the file alone and approvals stay in the client. Fix the file, then restart Harnu.'
    )
    // SettingHint's base colour stays on the node, as on the pane's "couldn't save" line.
    expect(line.classes()).toContain('text-warning')
  })

  it('says it quietly while the group is in place', async () => {
    list = [CLAUDE, { ...HOOKED, hookFile: { path: '~/h.json', state: 'installed' } }]
    const w = await open()
    const line = row(w, 'copilot').get('[data-test="hook-file"]')
    expect(line.text()).toBe('Harnu keeps one hook group, harnu, in ~/h.json.')
    expect(line.classes()).toContain('text-text-3')
    expect(line.classes()).not.toContain('text-warning')
  })

  it.each(['disabled', 'missing', 'changed'] as const)('warns when it is %s', async (state) => {
    list = [CLAUDE, { ...HOOKED, hookFile: { path: '~/h.json', state } }]
    const w = await open()
    const line = row(w, 'copilot').get('[data-test="hook-file"]')
    expect(line.text()).toContain('~/h.json')
    expect(line.classes()).toContain('text-warning')
  })

  // T545 E10 (delta 2): the file's state alone would say all is well, or promise a rewrite.
  it.each([
    ['installed', 'check-pending', 'Checking that'],
    ['installed', 'check-failed', 'did not run'],
    ['missing', 'client-too-old', "too old for Harnu's hooks"],
    ['missing', 'path-percent', 'holds a % sign'],
    ['changed', 'path-quote', 'holds a " sign'],
    ['missing', 'system-root', 'SystemRoot']
  ] as const)('%s with %s says why, in the warning colour', async (state, problem, said) => {
    list = [CLAUDE, { ...HOOKED, hookFile: { path: '~/h.json', state, problem } }]
    const w = await open()
    const line = row(w, 'copilot').get('[data-test="hook-file"]')
    expect(line.text()).toContain(said)
    expect(line.text()).toContain('approvals stay in the client')
    expect(line.text()).not.toContain('writes it again')
    expect(line.classes()).toContain('text-warning')
  })

  it('shows no such line for a client that writes none, or one that is off', async () => {
    list = [CLAUDE, { ...HOOKED, hookFile: null }]
    let w = await open()
    expect(w.find('[data-test="hook-file"]').exists()).toBe(false)
    w.unmount()
    list = [CLAUDE, { ...HOOKED, enabled: false }]
    setActivePinia(createPinia())
    w = await open()
    expect(w.find('[data-test="hook-file"]').exists()).toBe(false)
  })

  it('says how to trust Harnu’s hook under a client that asks for it, while it is on (T545 F6)', async () => {
    const asks = { ...COPILOT_OFF, displayName: 'Codex CLI', enabled: true, hookNeedsTrust: true }
    list = [CLAUDE, asks as ClientInfo]
    let w = await open()
    const line = row(w, 'copilot').get('[data-test="hook-trust"]').text()
    expect(line).toContain('Codex CLI')
    for (const step of ['/hooks', 'PreToolUse', 'harnu-hook.sh']) expect(line).toContain(step)
    expect(row(w, 'claude').find('[data-test="hook-trust"]').exists()).toBe(false)
    w.unmount()
    list = [CLAUDE, { ...asks, enabled: false } as ClientInfo]
    setActivePinia(createPinia())
    w = await open()
    expect(w.find('[data-test="hook-trust"]').exists()).toBe(false)
  })

  it('lists the Unmanaged CLIs only while that setting is on', async () => {
    let w = await open()
    expect(w.find('[data-test="unmanaged-clients"]').exists()).toBe(false)
    w.unmount()
    setUnmanagedClientsEnabled(true)
    w = await open()
    const u = w.get('[data-test="unmanaged-clients"]')
    expect(u.text()).toContain('Codex')
    expect(u.text()).toContain('Aider')
  })

  it('T545 F7: Codex, off, has its experimental row and switch, as Copilot', async () => {
    list = [CLAUDE, COPILOT_OFF, CODEX_OFF]
    const w = await open()
    const codex = row(w, 'codex')
    expect(codex.text()).toContain('Codex CLI')
    expect(codex.text()).toContain('Experimental')
    expect(codex.get('[role="switch"]').attributes()).toMatchObject({
      'aria-label': 'Use Codex CLI',
      'aria-checked': 'false'
    })
    expect(w.findAll('[data-test="client-matrix"] [data-cell="codex"]')).toHaveLength(11)
  })

  it('T545 F7: a client that is on is not listed as Unmanaged too', async () => {
    setUnmanagedClientsEnabled(true)
    list = [CLAUDE, CODEX_OFF]
    let w = await open()
    expect(w.get('[data-test="unmanaged-clients"]').text()).toContain('Codex')
    w.unmount()
    setActivePinia(createPinia())
    list = [CLAUDE, { ...CODEX_OFF, enabled: true }]
    w = await open()
    expect(w.get('[data-test="unmanaged-clients"]').text()).not.toContain('Codex')
    expect(w.get('[data-test="unmanaged-clients"]').text()).toContain('Aider')
  })

  it('draws the matrix from the gates: a check for on, the fallback for off', async () => {
    const w = await open()
    const matrix = w.get('[data-test="client-matrix"]')
    expect(matrix.findAll('tbody tr')).toHaveLength(11)
    const fork = matrix.get('[data-row="fork"]')
    expect(fork.get('[data-cell="claude"] [aria-label="Available"]').exists()).toBe(true)
    expect(fork.get('[data-cell="copilot"]').text()).toBe('Hidden')
  })
})

describe('ClientMenu → Codex (T545 F7)', () => {
  const menu = async (codex: ClientInfo): Promise<VueWrapper> => {
    const { default: ClientMenu } = await import('../src/renderer/src/components/ClientMenu.vue')
    const w = mount(ClientMenu, {
      props: { clients: [CLAUDE, codex] },
      global: { plugins: [i18n], stubs: { Teleport: true } }
    })
    wrappers.push(w)
    return w
  }

  it('off: with the installed clients, to turn on; the Unmanaged list stays as it was', async () => {
    setUnmanagedClientsEnabled(true)
    const w = await menu(CODEX_OFF)
    expect(w.get('[data-group="installed"]').text()).toContain('Codex CLI')
    expect(w.get('[data-group="installed"]').text()).toContain('Turn on')
    expect(w.get('[data-group="unmanaged"]').text()).toContain('Codex')
  })

  it('on: with the installed clients, and not as Unmanaged too', async () => {
    setUnmanagedClientsEnabled(true)
    const w = await menu({ ...CODEX_OFF, enabled: true })
    expect(w.get('[data-group="installed"]').text()).toContain('Codex CLI')
    expect(w.get('[data-group="installed"]').text()).not.toContain('Turn on')
    expect(w.get('[data-group="unmanaged"]').text()).not.toContain('Codex')
    expect(w.get('[data-group="unmanaged"]').text()).toContain('Aider')
  })

  it('not installed: its install command to copy', async () => {
    const w = await menu({ ...CODEX_OFF, installed: false, cliVersion: null })
    expect(w.text()).toContain('npm install -g @openai/codex')
  })
})

describe('ClientMenu → a client not checked yet', () => {
  it('is listed as checking, under no heading, never as installed', async () => {
    const { default: ClientMenu } = await import('../src/renderer/src/components/ClientMenu.vue')
    const unchecked = { ...COPILOT_OFF, enabled: true, installed: null, cliVersion: null }
    const w = mount(ClientMenu, {
      props: { clients: [CLAUDE, unchecked] },
      global: { plugins: [i18n], stubs: { Teleport: true } }
    })
    wrappers.push(w)
    expect(w.get('[data-group="installed"]').text()).not.toContain('Copilot CLI')
    expect(w.get('[data-group="checking"]').text()).toContain('Copilot CLI')
    expect(w.get('[data-group="checking"]').text()).toContain('Checking…')
  })
})

describe('ClientMenu → placement', () => {
  /** A rect for the "+" and a measured height for the menu (jsdom lays nothing out). */
  function layout(plus: DOMRect, menuHeight: number): void {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element
    ) {
      if ((this as HTMLElement).dataset?.test === 'client-menu')
        return { ...plus, top: 0, bottom: menuHeight, height: menuHeight, width: 260 } as DOMRect
      return plus
    })
  }
  const rect = (left: number, top: number): DOMRect =>
    ({
      left,
      top,
      right: left + 24,
      bottom: top + 24,
      width: 24,
      height: 24,
      x: left,
      y: top
    }) as DOMRect

  async function openMenu(): Promise<HTMLElement> {
    const { default: ClientMenu } = await import('../src/renderer/src/components/ClientMenu.vue')
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const w = mount(ClientMenu, {
      props: { clients: [CLAUDE, COPILOT_OFF], anchor },
      global: { plugins: [i18n] },
      attachTo: host
    })
    wrappers.push(w)
    await flushPromises()
    return document.querySelector('[data-test="client-menu"]') as HTMLElement
  }

  afterEach(() => vi.restoreAllMocks())

  it('leaves the dialog: rendered under body, fixed 4px under the +', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true })
    layout(rect(500, 300), 200)
    const menu = await openMenu()
    expect(menu.parentElement).toBe(document.body)
    expect(menu.classList.contains('fixed')).toBe(true)
    expect(menu.style.top).toBe('328px')
    expect(menu.style.left).toBe('500px')
  })

  it('opens above the + when it does not fit below, held 8px inside the window', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 700, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true })
    layout(rect(500, 600), 300)
    const menu = await openMenu()
    expect(menu.style.top).toBe('296px')
  })

  it('never runs off the right edge of the window', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 700, configurable: true })
    layout(rect(600, 300), 200)
    const menu = await openMenu()
    expect(menu.style.left).toBe('432px')
  })
})

describe('ClientMenu → Turn on', () => {
  it('an installed client that is off offers Turn on, which opens Settings → Clients', async () => {
    const { default: ClientMenu } = await import('../src/renderer/src/components/ClientMenu.vue')
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    const ui = useUiStore()
    const opened = vi.spyOn(ui, 'openSettings').mockImplementation(() => {})
    const w = mount(ClientMenu, {
      props: { clients: [CLAUDE, COPILOT_OFF] },
      global: { plugins: [i18n], stubs: { Teleport: true } }
    })
    wrappers.push(w)
    expect(w.findAll('[data-test="client-turn-on"]')).toHaveLength(1)
    await w.get('[data-test="client-turn-on"]').trigger('click')
    expect(opened).toHaveBeenCalledWith('clients')
    expect(w.emitted('close')).toHaveLength(1)
  })
})

/** T545 E6: an installed experimental client outside its tested range says which one it was. */
describe('a version Harnu has not tested', () => {
  const AGY = (version: string, within: boolean): ClientInfo => ({
    provider: 'antigravity',
    displayName: 'Antigravity CLI',
    installCommand: null,
    resumeCommand: null,
    experimental: true,
    enabled: true,
    enabledAfterRestart: true,
    installed: true,
    cliVersion: version,
    manifest: {
      ...structuredClone(ANTIGRAVITY_MANIFEST_DEFAULTS),
      cliVersion: version,
      withinTestedRange: within
    }
  })

  it('names both versions, in the warning colour', async () => {
    list = [CLAUDE, AGY('1.7.0', false)]
    const w = await open()
    const line = row(w, 'antigravity').get('[data-test="version-untested"]')
    expect(line.text()).toBe('Installed · 1.7.0, tested up to 1.6.2')
    expect(line.classes()).toContain('text-warning')
  })

  it('is the plain line in range, and for Claude Code whatever its version', async () => {
    list = [
      {
        ...CLAUDE,
        manifest: { ...CLAUDE.manifest!, withinTestedRange: false }
      },
      AGY('1.5.30', true)
    ]
    const w = await open()
    expect(w.find('[data-test="version-untested"]').exists()).toBe(false)
    expect(row(w, 'antigravity').text()).toContain('Installed · 1.5.30')
    expect(row(w, 'claude').text()).toContain('Installed · 2.1.300')
    expect(row(w, 'antigravity').find('.text-warning').exists()).toBe(false)
  })
})

// T545 E10 (D-13): a client whose Windows code nobody has run says so on its row.
describe('a client Harnu has not checked on this system', () => {
  const HERE: ClientInfo = { ...COPILOT_OFF, unverifiedHere: true }

  it('says so under the version, in the warning colour, on or off', async () => {
    for (const enabled of [false, true]) {
      setActivePinia(createPinia())
      list = [CLAUDE, { ...HERE, enabled, enabledAfterRestart: enabled }]
      const w = await open()
      const line = row(w, 'copilot').get('[data-test="unverified-here"]')
      expect(line.text()).toBe('Not yet checked on this system. It may not work here.')
      expect(line.classes()).toContain('text-warning')
      expect(row(w, 'copilot').text()).toContain('Installed · 1.0.124')
    }
  })

  it('shows no such line for a checked client', async () => {
    const w = await open()
    expect(w.find('[data-test="unverified-here"]').exists()).toBe(false)
  })
})

// BUG-43: Codex on Windows. The row says why, and its switch cannot promise a session.
describe('a client that does not run on this system yet', () => {
  const HERE: ClientInfo = {
    ...CODEX_OFF,
    unsupportedHere: 'Windows',
    installed: null,
    cliVersion: null
  }

  it('says so on its row, with its switch off and disabled, and no install command', async () => {
    list = [CLAUDE, COPILOT_OFF, HERE]
    const w = await open()
    const codex = row(w, 'codex')
    const line = codex.get('[data-test="unsupported-here"]')
    expect(line.text()).toBe('Codex CLI does not run on Windows yet.')
    expect(line.classes()).toContain('text-warning')
    const toggle = codex.get('[role="switch"]')
    expect(toggle.attributes('aria-checked')).toBe('false')
    expect(toggle.attributes('disabled')).toBeDefined()
    await toggle.trigger('click')
    expect(setEnabled).not.toHaveBeenCalled()
    expect(codex.text()).not.toContain('npm install')
    expect(w.find('[data-test="restart-hint"]').exists()).toBe(false)
  })

  it('is not checked for a version and has no column in the table; the others are as before', async () => {
    list = [CLAUDE, { ...COPILOT_OFF, installed: null }, HERE]
    const w = await open()
    const probed = vi.mocked(window.api.clientsProbe).mock.calls.map(([a]) => a.provider)
    expect(probed).toEqual(['copilot'])
    expect(w.findAll('[data-col]').map((c) => c.attributes('data-col'))).toEqual([
      'claude',
      'copilot'
    ])
    expect(row(w, 'copilot').find('[data-test="unsupported-here"]').exists()).toBe(false)
    expect(row(w, 'copilot').get('[role="switch"]').attributes('disabled')).toBeUndefined()
  })
})
