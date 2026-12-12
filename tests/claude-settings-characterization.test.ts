// @vitest-environment jsdom
/**
 * T545 D5 (plan Task 1): Claude's launch form, its config pane and its argv, as they are before the
 * settings move behind the adapter. D5 moves Claude's data into `providers/claude/` and renders it
 * with generic components; these snapshots are the proof that nothing a Claude user sees, saves or
 * launches changed. Never update a snapshot here to make a D5 change pass.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import ClaudeBootForm from '../src/renderer/src/components/ClaudeBootForm.vue'
import ClaudeConfigPane from '../src/renderer/src/components/ClaudeConfigPane.vue'
import NewSessionDialog from '../src/renderer/src/components/NewSessionDialog.vue'
import en from '../src/renderer/src/i18n/en.json'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import { ALLOWED_SETTINGS_PATHS } from '../src/main/claude-settings'
import { buildClaudeArgs, type ClaudeBootConfig } from '../src/main/claude-args'
import { claudeClientInfoForTests } from './helpers/client-infos'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const SETTINGS_FIXTURE = {
  model: 'opus',
  permissions: { defaultMode: 'plan', allow: ['Bash(git status)'] },
  hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'harnu-hook' }] }] },
  statusLine: { type: 'command', command: 'harnu-statusline' },
  someFutureKey: { nested: [1, 2, 3] }
}

function stubApi(): void {
  ;(globalThis as unknown as { window: Window }).window.api = {
    clientsList: vi.fn().mockResolvedValue([claudeClientInfoForTests()]),
    onClientsChanged: vi.fn().mockReturnValue(() => {}),
    clientsProbe: vi.fn().mockResolvedValue(undefined),
    claudeConfigGetGlobal: vi.fn().mockResolvedValue({}),
    claudeConfigListEndpoints: vi.fn().mockResolvedValue([]),
    claudeConfigGetResolved: vi.fn().mockResolvedValue({ model: 'sonnet' }),
    claudeConfigGetFolder: vi.fn().mockResolvedValue({}),
    claudeSettingsRead: vi.fn().mockResolvedValue({
      path: '/home/user/.claude/settings.json',
      settings: SETTINGS_FIXTURE,
      exists: true,
      corrupt: false
    }),
    claudeSettingsPatch: vi.fn().mockResolvedValue({ ok: true })
  } as unknown as Window['api']
}

let wrappers: VueWrapper[] = []
const plugins = { global: { plugins: [i18n], stubs: { Teleport: true } } }

beforeEach(async () => {
  setActivePinia(createPinia())
  stubApi()
  await useClientsStore().load()
})
afterEach(() => {
  for (const w of wrappers) w.unmount()
  wrappers = []
})

describe('Claude settings before and after D5 (characterization)', () => {
  const filled: ClaudeBootConfig = {
    model: 'opus',
    effort: 'high',
    permissionMode: 'acceptEdits',
    chrome: false,
    appendSystemPrompt: 'Be brief.',
    addDirs: ['/work/shared'],
    allowedTools: ['Read'],
    mcpConfig: ['/work/mcp.json'],
    agent: 'reviewer',
    verbose: true,
    extraArgs: '--debug --resume x'
  }

  for (const scope of ['global', 'folder', 'session'] as const) {
    it(`renders the launch form in the ${scope} scope unchanged`, async () => {
      const w = mount(ClaudeBootForm, {
        ...plugins,
        props: {
          modelValue: scope === 'global' ? filled : { effort: 'low' },
          scope,
          ...(scope === 'global' ? {} : { inherited: filled })
        }
      })
      wrappers.push(w)
      await flushPromises()
      expect(w.html()).toMatchSnapshot()
    })
  }

  it('renders the config pane unchanged', async () => {
    const w = mount(ClaudeConfigPane, plugins)
    wrappers.push(w)
    await flushPromises()
    expect(w.html()).toMatchSnapshot()
  })

  it('renders the New session dialog with one client and Advanced open unchanged', async () => {
    const w = mount(NewSessionDialog, plugins)
    wrappers.push(w)
    const ui = useUiStore()
    ui.newSessionPath = '/work/example-web'
    ui.dialog = 'newSession'
    await flushPromises()
    await w.get('[data-test="new-session-advanced"]').trigger('click')
    await flushPromises()
    expect(w.html()).toMatchSnapshot()
  })

  it('keeps the settings.json write allowlist', () => {
    expect([...ALLOWED_SETTINGS_PATHS].sort()).toMatchSnapshot()
  })

  it('builds the same argv for every launch field', () => {
    expect(
      buildClaudeArgs(['--session-id', '00000000-0000-4000-8000-000000000000'], {
        ...filled,
        systemPrompt: 'You are a reviewer.',
        prePrompt: 'Start here.',
        disallowedTools: ['Write'],
        strictMcpConfig: true,
        name: 'review',
        settings: '/work/settings.json',
        settingSources: 'user,project',
        fromPr: '42',
        ide: true,
        bare: true,
        safeMode: true,
        dangerouslySkipPermissions: true
      })
    ).toMatchSnapshot()
  })
})
