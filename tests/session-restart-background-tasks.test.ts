// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { request } from 'node:http'
import { i18n } from '@renderer/i18n'
import { startHookServer } from '../src/main/hook-bridge'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useSessionActions } from '../src/renderer/src/composables/useSessionActions'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent', isPackaged: false } }))

/**
 * T936 — the whole path: the `Stop` payload Claude Code posts, through the real hook server and the
 * real store, to Restart. The session itself reads idle and has no running subagent of its own.
 */

const lead = '5624b759-0000-4000-8000-000000000001'
let cb: Record<string, ((p: never) => void) | undefined>
let close: (() => Promise<void>) | null = null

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
            sessionId: lead,
            fullPath: `/x/alpha/${lead}.jsonl`,
            firstPrompt: '',
            summary: 'lead',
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

async function mainTurnEndsWith(type: string): Promise<ReturnType<typeof useSessionsStore>> {
  const sessions = useSessionsStore()
  await sessions.init()
  const server = await startHookServer(() => {}, 'tok', {
    onBackgroundAgents: (sessionId: string, agentIds: string[]) =>
      cb.onBackgroundAgents?.({ sessionId, agentIds } as never)
  })
  close = server.close
  await new Promise<void>((resolve, reject) => {
    const req = request({ port: server.port, method: 'POST', path: '/hook/tok/Stop/_' }, (res) =>
      res.resume().on('end', () => resolve())
    )
    req.on('error', reject)
    req.end(
      JSON.stringify({
        session_id: lead,
        hook_event_name: 'Stop',
        background_tasks: [{ id: 'wnipc4j2c', type, status: 'running' }]
      })
    )
  })
  return sessions
}

describe('restart while a background task is listed', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    installWindow()
  })
  afterEach(async () => {
    await close?.()
    close = null
  })

  it('asks first while a workflow agent runs', async () => {
    const sessions = await mainTurnEndsWith('workflow')
    const reload = vi.spyOn(sessions, 'reloadSession')
    actions().run.restart(lead)
    expect(reload).not.toHaveBeenCalled()
    expect(useUiStore().dialog).toBe('restartSession')
  })

  it('restarts at once when only a background shell runs', async () => {
    const sessions = await mainTurnEndsWith('shell')
    const reload = vi.spyOn(sessions, 'reloadSession')
    actions().run.restart(lead)
    expect(reload).toHaveBeenCalledWith(lead)
    expect(useUiStore().dialog).toBeNull()
  })
})
