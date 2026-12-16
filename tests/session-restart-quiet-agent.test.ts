// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useSessionActions } from '../src/renderer/src/composables/useSessionActions'
import type { FolderEntry } from '../src/preload'

/**
 * T936 — a background agent that writes nothing while a long tool call runs is still running. The
 * sidebar calls it `done` after 15 s of silence; Restart must not, until a hook says it ended.
 */

let cb: Record<string, ((p: never) => void) | undefined>

function installWindow(): void {
  cb = {}
  const on =
    (name: string) =>
    (fn: (p: never) => void): (() => void) => {
      cb[name] = fn
      return () => undefined
    }
  const known: Record<string, unknown> = {
    foldersLoad: async () => [
      {
        path: '/repos/alpha',
        alias: 'alpha',
        gitBranch: 'main',
        sessions: [
          {
            sessionId: 's-a',
            fullPath: '/x/alpha/s-a.jsonl',
            firstPrompt: '',
            summary: 's-a',
            modified: new Date().toISOString(),
            projectPath: '/repos/alpha',
            status: 'idle',
            taskState: 'idle',
            agents: [],
            resumable: true
          }
        ]
      }
    ],
    userProjectsList: async () => ({ projects: [], hiddenPaths: [] }),
    orchestratorListArmed: async () => [],
    approvalsList: async () => [],
    fleetReportShellSessions: () => undefined
  }
  Object.assign(window, {
    api: new Proxy(known, {
      get: (t, k: string) => (k in t ? t[k] : k.startsWith('on') ? on(k) : async () => undefined),
      has: () => true
    })
  })
}

function actions(): ReturnType<typeof useSessionActions> {
  let out!: ReturnType<typeof useSessionActions>
  mount(
    defineComponent({
      setup() {
        out = useSessionActions()
        return () => h('div')
      }
    }),
    { global: { plugins: [i18n] } }
  )
  return out
}

/** The main turn ended with one background agent, which then stays quiet past the sidebar's window. */
async function quietAgent(): Promise<ReturnType<typeof useSessionsStore>> {
  const sessions = useSessionsStore()
  await sessions.init()
  vi.useFakeTimers()
  cb.onSubagentUpdated!({
    slug: 'alpha',
    parentSessionId: 's-a',
    agentId: 'a1',
    meta: {}
  } as never)
  cb.onBackgroundAgents?.({ sessionId: 's-a', agentIds: ['a1'] } as never)
  vi.advanceTimersByTime(18_000)
  return sessions
}

describe('restart with a quiet background agent', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    installWindow()
  })
  afterEach(() => vi.useRealTimers())

  it('asks first after the agent has been quiet for more than 15 s', async () => {
    const sessions = await quietAgent()
    // The sidebar is unchanged: it still reads the agent as done.
    expect(sessions.allSessions[0].agents![0].status).toBe('done')
    const reload = vi.spyOn(sessions, 'reloadSession')
    actions().run.restart('s-a')
    expect(reload).not.toHaveBeenCalled()
    expect(useUiStore().dialog).toBe('restartSession')
  })

  it('restarts at once when a hook has said the agent ended', async () => {
    const sessions = await quietAgent()
    cb.onBackgroundAgents?.({ sessionId: 's-a', agentIds: [] } as never)
    const reload = vi.spyOn(sessions, 'reloadSession')
    actions().run.restart('s-a')
    expect(reload).toHaveBeenCalledWith('s-a')
    expect(useUiStore().dialog).toBeNull()
  })

  it('forgets the agents once the process has been restarted', async () => {
    const sessions = await quietAgent()
    sessions.reloadSession('s-a')
    const reload = vi.spyOn(sessions, 'reloadSession')
    actions().run.restart('s-a')
    expect(reload).toHaveBeenCalledWith('s-a')
    expect(useUiStore().dialog).toBeNull()
  })
})
