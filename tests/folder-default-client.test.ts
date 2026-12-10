// @vitest-environment jsdom
/**
 * T545 D4 (design.md §6 Claude Boot, D-8): with two or more enabled clients, the per-folder Startup
 * dialog has a Default client row, saved as `client` in the folder scope. One client: no row.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import ClaudeBootDialog from '../src/renderer/src/components/ClaudeBootDialog.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useClaudeBootStore } from '../src/renderer/src/stores/claudeBoot'
import { useRoutingPolicyStore } from '../src/renderer/src/stores/routingPolicy'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import type { ClientInfo } from '../src/shared/agent-adapter'

const base = {
  installCommand: null,
  resumeCommand: null,
  enabledAfterRestart: true,
  installed: true,
  cliVersion: '1.0.0',
  manifest: null
}
const CLAUDE: ClientInfo = {
  ...base,
  provider: 'claude',
  displayName: 'Claude Code',
  experimental: false,
  enabled: true
}
const COPILOT: ClientInfo = {
  ...base,
  provider: 'copilot',
  displayName: 'Copilot CLI',
  experimental: true,
  enabled: true
}

let w: VueWrapper | null = null
let saved: Array<Record<string, unknown>> = []

async function open(
  infos: ClientInfo[],
  folderCfg: Record<string, unknown> = {}
): Promise<VueWrapper> {
  ;(globalThis as unknown as { window: Window }).window.api = new Proxy(
    {},
    { get: () => vi.fn().mockResolvedValue(undefined) }
  ) as unknown as Window['api']
  useClientsStore().infos = infos
  const boot = useClaudeBootStore()
  vi.spyOn(boot, 'init').mockResolvedValue(undefined)
  vi.spyOn(boot, 'getFolder').mockResolvedValue(folderCfg)
  vi.spyOn(boot, 'getResolved').mockResolvedValue({})
  vi.spyOn(boot, 'saveFolder').mockImplementation(async (_p, cfg) => {
    saved.push(cfg as Record<string, unknown>)
  })
  vi.spyOn(useRoutingPolicyStore(), 'getFolder').mockResolvedValue({})
  w = mount(ClaudeBootDialog, { global: { plugins: [i18n], stubs: { Teleport: true } } })
  const ui = useUiStore()
  ui.claudeBootPath = '/work/Demo'
  ui.dialog = 'claudeBoot'
  await flushPromises()
  return w
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  saved = []
})
afterEach(() => {
  w?.unmount()
  w = null
  vi.useRealTimers()
})

describe('Startup dialog → Default client', () => {
  it('is absent with one enabled client', async () => {
    const d = await open([CLAUDE])
    expect(d.find('[data-test="folder-client"]').exists()).toBe(false)
  })

  it('saves the picked client in the folder scope, and the neutral pill clears it', async () => {
    const d = await open([CLAUDE, COPILOT], { model: 'opus' })
    const row = () => d.get('[data-test="folder-client"]')
    const radios = () => row().findAll('[role="radio"]')
    expect(radios().map((r) => r.text())).toEqual([
      'Claude Code (default)',
      'Copilot CLI Experimental'
    ])
    await radios()[1].trigger('click')
    vi.advanceTimersByTime(250)
    expect(saved.at(-1)).toEqual({ model: 'opus', client: 'copilot' })
    await radios()[0].trigger('click')
    vi.advanceTimersByTime(250)
    expect(saved.at(-1)).toEqual({ model: 'opus' })
  })
})
