// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useSessionActions } from '../src/renderer/src/composables/useSessionActions'
import { isSessionBusy } from '../src/renderer/src/components/session-menu-core'
import RestartSessionDialog from '../src/renderer/src/components/RestartSessionDialog.vue'
import type { FolderEntry, TaskState } from '../src/preload'

/**
 * T936 — Restart session asks first when it would cut off work in flight. The menu item and the
 * `session.restart` binding both run `useSessionActions().run.restart`, so the gate is tested there.
 */

const running = [{ status: 'done' }, { status: 'running' }] as const
const finished = [{ status: 'done' }] as const

describe('isSessionBusy', () => {
  it('is busy while working or waiting for input', () => {
    expect(isSessionBusy({ taskState: 'working' })).toBe(true)
    expect(isSessionBusy({ taskState: 'needs-input' })).toBe(true)
  })

  it('is not busy in any other task state, or with none', () => {
    for (const taskState of ['idle', 'completed', 'failed', 'stopped', undefined] as const) {
      expect(isSessionBusy({ taskState }), String(taskState)).toBe(false)
      expect(isSessionBusy({ taskState, subagents: [...finished] }), String(taskState)).toBe(false)
    }
  })

  it('is busy while any subagent is running, whatever the task state', () => {
    for (const taskState of ['idle', 'completed', 'failed', 'stopped', undefined] as const) {
      expect(isSessionBusy({ taskState, subagents: [...running] }), String(taskState)).toBe(true)
    }
  })
})

const DISK = [
  {
    path: '/repos/alpha',
    alias: 'alpha',
    gitBranch: 'main',
    sessions: [
      {
        sessionId: 's-a',
        summary: 's-a',
        firstPrompt: '',
        modified: '2026-10-20T10:00:00.000Z',
        status: 'idle',
        taskState: 'idle',
        fullPath: '/home/u/.claude/projects/x/s-a.jsonl',
        resumable: true,
        projectPath: '/repos/alpha'
      }
    ]
  }
] as unknown as FolderEntry[]

function installWindow(): void {
  ;(window as unknown as { api: unknown }).api = {
    foldersLoad: vi.fn(async () => DISK),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
    orchestratorListArmed: vi.fn(async () => []),
    probeGit: vi.fn(async () => []),
    getPathForFile: vi.fn(() => null)
  }
}

/** Run a composable inside a real component setup (it calls `useI18n`). */
function withSetup<T>(fn: () => T): T {
  let out!: T
  mount(
    defineComponent({
      setup() {
        out = fn()
        return () => h('div')
      }
    }),
    { global: { plugins: [i18n] } }
  )
  return out
}

function setState(taskState: TaskState | undefined, agents: string[] = []): void {
  const s = useSessionsStore().allSessions.find((x) => x.sessionId === 's-a')!
  s.taskState = taskState
  s.subagents = agents.map((status, i) => ({ agentId: `a-${i}`, status })) as never
}

describe('restart gate', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    localStorage.clear()
    installWindow()
    await useSessionsStore().reloadModel()
  })

  function setup(): {
    reload: ReturnType<typeof vi.spyOn>
    ui: ReturnType<typeof useUiStore>
    actions: ReturnType<typeof useSessionActions>
  } {
    const reload = vi.spyOn(useSessionsStore(), 'reloadSession').mockImplementation(() => {})
    return { reload, ui: useUiStore(), actions: withSetup(() => useSessionActions()) }
  }

  const busy: [string, TaskState, string[]][] = [
    ['working', 'working', []],
    ['needs-input', 'needs-input', []],
    ['idle with a running subagent', 'idle', ['running']]
  ]

  it.each(busy)('asks first on a %s session and restarts nothing', (_, taskState, agents) => {
    const { reload, ui, actions } = setup()
    setState(taskState, agents)
    actions.run.restart('s-a')
    expect(reload).not.toHaveBeenCalled()
    expect(ui.dialog).toBe('restartSession')
    expect(ui.restartSessionId).toBe('s-a')
    expect(ui.toasts).toHaveLength(0)
  })

  it.each(['idle', 'completed', 'failed', 'stopped', undefined] as const)(
    'restarts a %s session at once, with no dialog',
    (taskState) => {
      const { reload, ui, actions } = setup()
      setState(taskState, ['done'])
      actions.run.restart('s-a')
      expect(reload).toHaveBeenCalledWith('s-a')
      expect(ui.dialog).toBeNull()
      expect(ui.toasts.at(-1)?.title).toBe(i18n.global.t('sessionMenu.restarted'))
    }
  )

  it('asks first when the agent running under an idle session came from the loaded model', async () => {
    // The shape the loader delivers: `Session.agents`, not a field the test invents.
    const disk = structuredClone(DISK) as unknown as { sessions: Record<string, unknown>[] }[]
    disk[0].sessions[0].agents = [{ agentId: 'a-0', parentSessionId: 's-a', status: 'running' }]
    ;(window as unknown as { api: { foldersLoad: unknown } }).api.foldersLoad = vi.fn(
      async () => disk
    )
    setActivePinia(createPinia())
    await useSessionsStore().reloadModel()
    const { reload, ui, actions } = setup()
    actions.run.restart('s-a')
    expect(reload).not.toHaveBeenCalled()
    expect(ui.dialog).toBe('restartSession')
  })

  it('restartNow runs the same restart on a busy session, for the confirm button', () => {
    const { reload, ui, actions } = setup()
    setState('working')
    actions.restartNow('s-a')
    expect(reload).toHaveBeenCalledWith('s-a')
    expect(ui.toasts.at(-1)?.title).toBe(i18n.global.t('sessionMenu.restarted'))
  })
})

describe('RestartSessionDialog', () => {
  let reload: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    document.body.innerHTML = ''
    setActivePinia(createPinia())
    installWindow()
    await useSessionsStore().reloadModel()
    reload = vi.spyOn(useSessionsStore(), 'reloadSession').mockImplementation(() => {})
    setState('working')
  })

  async function openDialog(): Promise<ReturnType<typeof useUiStore>> {
    mount(RestartSessionDialog, { attachTo: document.body, global: { plugins: [i18n] } })
    useUiStore().openRestartSession('s-a')
    await flushPromises()
    return useUiStore()
  }

  const button = (test: string): HTMLButtonElement =>
    document.body.querySelector<HTMLButtonElement>(`[data-test='${test}']`)!

  it('says why, and focuses Cancel', async () => {
    await openDialog()
    expect(document.body.textContent).toContain(i18n.global.t('sessionMenu.restartConfirm.body'))
    expect(document.activeElement).toBe(button('restart-cancel'))
    expect(reload).not.toHaveBeenCalled()
  })

  it('restarts only on Restart', async () => {
    const ui = await openDialog()
    button('restart-confirm').click()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledWith('s-a')
    expect(ui.dialog).toBeNull()
  })

  it.each(['cancel', 'escape', 'scrim'])('%s closes it and restarts nothing', async (how) => {
    const ui = await openDialog()
    if (how === 'cancel') button('restart-cancel').click()
    else if (how === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    else
      document.body
        .querySelector('[role="presentation"]')!
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await flushPromises()
    expect(ui.dialog).toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })
})
