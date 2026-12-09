// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'

vi.mock('../src/renderer/src/stores/notify-dispatch', () => ({
  dispatchNotification: vi.fn(() => true)
}))

import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { dispatchNotification } from '../src/renderer/src/stores/notify-dispatch'
import {
  clientDisplayName,
  setUnmanagedClientsEnabled,
  terminalView,
  unmanagedClientsEnabled
} from '../src/renderer/src/lib/unmanaged-clients'
import { terminalGlyph } from '../src/renderer/src/components/session-dot'
import type { FolderEntry } from '../src/preload'

/**
 * T544 (spec docs/specs/2026-12-09-t544-terminal-only-tier/spec.md): with the setting on, a folder
 * terminal whose detector names a CLI other than Claude is Unmanaged. Its screen guess is withheld
 * (no `taskState`, so no notification and no urgency), it paints `unknown`, and it is reported to
 * main as Unmanaged. With the setting off, nothing changes from before.
 */

const FOLDER = '/repo/foo'

type Handler = ((p: unknown) => void) | undefined

function installApi(): { handlers: Record<string, Handler>; report: ReturnType<typeof vi.fn> } {
  const handlers: Record<string, Handler> = {}
  const capture =
    (name: string) =>
    (cb: (p: unknown) => void): (() => void) => {
      handlers[name] = cb
      return () => {
        handlers[name] = undefined
      }
    }
  const report = vi.fn()
  const folder: FolderEntry = { path: FOLDER, alias: 'foo', gitBranch: 'main', sessions: [] }
  ;(globalThis as unknown as { window: unknown }).window = {
    api: {
      foldersLoad: vi.fn(async () => [folder]),
      userProjectsList: vi.fn(async () => ({ projects: [FOLDER], hiddenPaths: [] })),
      orchestratorListArmed: vi.fn(async () => []),
      onProjectAdded: capture('projectAdded'),
      onProjectRemoved: capture('projectRemoved'),
      onSessionAdded: capture('sessionAdded'),
      onSessionRemoved: capture('sessionRemoved'),
      onSessionUpdated: capture('sessionUpdated'),
      onIndexUpdated: capture('indexUpdated'),
      onWatcherDegraded: capture('watcherDegraded'),
      onSubagentUpdated: capture('subagentUpdated'),
      onSubagentRemoved: capture('subagentRemoved'),
      onHook: capture('hook'),
      onScreenState: capture('screenState'),
      onSessionRegistry: capture('sessionRegistry'),
      fleetReportShellSessions: report,
      onApprovalPending: capture('approvalPending'),
      onApprovalResolved: capture('approvalResolved'),
      approvalsList: vi.fn(async () => []),
      onNotifyActivate: capture('notifyActivate'),
      onFleetChanged: capture('fleetChanged'),
      notify: vi.fn()
    }
  }
  return { handlers, report }
}

async function setup(): Promise<{
  store: ReturnType<typeof useSessionsStore>
  id: string
  screen: (taskState: string | null, agent: string | null) => void
  report: ReturnType<typeof vi.fn>
}> {
  const { handlers, report } = installApi()
  const store = useSessionsStore()
  await store.init()
  const id = store.createFolderTerminal(FOLDER)
  if (!id) throw new Error('no folder terminal')
  const screen = (taskState: string | null, agent: string | null): void =>
    handlers.screenState?.({ sessionId: id, taskState, agent })
  return { store, id, screen, report }
}

const taskStateOf = (store: ReturnType<typeof useSessionsStore>, id: string): unknown =>
  store.findSessionById(id)?.taskState

let pinia: Pinia

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  setUnmanagedClientsEnabled(false)
  vi.mocked(dispatchNotification).mockClear()
})
afterEach(() => {
  // A store's watch on the module-level setting outlives its test unless the store is disposed.
  ;(pinia as unknown as { _s: Map<string, { $dispose(): void }> })._s.forEach((st) => st.$dispose())
  delete (globalThis as unknown as { window?: unknown }).window
  try {
    localStorage.removeItem('om2tab.unmanagedClients')
  } catch {
    /* no storage in this environment */
  }
})

describe('setting off keeps the screen-derived state', () => {
  it('applies the screen state and notifies with the setting off', async () => {
    const { store, id, screen } = await setup()
    screen('needs-input', 'codex')
    expect(taskStateOf(store, id)).toBe('needs-input')
    expect(store.unmanagedClientOf(id)).toBeUndefined()
    expect(vi.mocked(dispatchNotification)).toHaveBeenCalled()
    expect(store.attentionCount).toBe(1)
    expect(terminalGlyph(store.findSessionById(id)!, store)).toBeNull()
  })

  it('applies the screen state with the setting on while no agent is named', async () => {
    setUnmanagedClientsEnabled(true)
    const { store, id, screen } = await setup()
    screen('working', null)
    expect(taskStateOf(store, id)).toBe('working')
    expect(store.unmanagedClientOf(id)).toBeUndefined()
  })
})

describe('unmanaged withholds the screen state', () => {
  it('keeps taskState undefined whatever arrives, with no notification and no urgency', async () => {
    setUnmanagedClientsEnabled(true)
    const { store, id, screen } = await setup()
    screen('needs-input', 'codex')
    expect(store.unmanagedClientOf(id)).toBe('codex')
    expect(taskStateOf(store, id)).toBeUndefined()
    screen('working', 'codex')
    screen('idle', 'codex')
    expect(taskStateOf(store, id)).toBeUndefined()
    expect(vi.mocked(dispatchNotification)).not.toHaveBeenCalled()
    expect(store.attentionCount).toBe(0)
    expect(terminalGlyph(store.findSessionById(id)!, store)).toBe('unknown')
  })
})

describe('unmanaged follows the agent, the close and the setting', () => {
  it('ends on agent null and applies the state that comes with it', async () => {
    setUnmanagedClientsEnabled(true)
    const { store, id, screen } = await setup()
    screen('working', 'codex')
    screen(null, null)
    expect(store.unmanagedClientOf(id)).toBeUndefined()
    expect(taskStateOf(store, id)).toBeUndefined()
    expect(store.screenAgentOf(id)).toBeNull()
  })

  it('ends when the terminal closes', async () => {
    setUnmanagedClientsEnabled(true)
    const { store, id, screen } = await setup()
    screen('working', 'aider')
    store.closeFolderTerminal(id)
    expect(store.unmanagedClientOf(id)).toBeUndefined()
    expect(store.screenAgentOf(id)).toBeNull()
  })

  it('turning the setting on withholds at once; off applies the latest state', async () => {
    const { store, id, screen } = await setup()
    screen('working', 'codex')
    expect(taskStateOf(store, id)).toBe('working')

    setUnmanagedClientsEnabled(true)
    await nextTick()
    expect(taskStateOf(store, id)).toBeUndefined()
    expect(store.attentionCount).toBe(0)

    screen('needs-input', 'codex') // arrives while withheld
    expect(taskStateOf(store, id)).toBeUndefined()

    setUnmanagedClientsEnabled(false)
    await nextTick()
    expect(taskStateOf(store, id)).toBe('needs-input')
  })
})

describe('claude is never unmanaged', () => {
  it('neither agent claude (any case) nor agent null makes a terminal Unmanaged', async () => {
    setUnmanagedClientsEnabled(true)
    const { store, id, screen } = await setup()
    screen('working', 'claude')
    expect(store.unmanagedClientOf(id)).toBeUndefined()
    expect(taskStateOf(store, id)).toBe('working')
    screen('working', 'Claude')
    expect(store.unmanagedClientOf(id)).toBeUndefined()
    screen('idle', null)
    expect(store.unmanagedClientOf(id)).toBeUndefined()
  })
})

describe('row and tab view model', () => {
  const t = (key: string, params?: Record<string, unknown>): string => {
    const text: Record<string, string> = {
      'unmanaged.rowLabel': '{client} · {n}',
      'unmanaged.tabHint': 'Unmanaged: no state, no approvals',
      'unmanaged.otherClient': 'Other CLI',
      'sidebar.terminalLabel': 'Terminal {n}'
    }
    return (text[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => String(params?.[k] ?? ''))
  }

  it('names the builtins, other and an override id', () => {
    expect(clientDisplayName('codex', t)).toBe('Codex')
    expect(clientDisplayName('aider', t)).toBe('Aider')
    expect(clientDisplayName('other', t)).toBe('Other CLI')
    expect(clientDisplayName('goose', t)).toBe('goose')
  })

  it('labels an Unmanaged terminal by its CLI and keeps today’s label otherwise', () => {
    expect(terminalView({ client: 'codex', n: 2, t })).toEqual({
      label: 'Codex · 2',
      tooltip: 'Codex · 2 · Unmanaged: no state, no approvals'
    })
    expect(terminalView({ client: 'aider', n: 1, t }).label).toBe('Aider · 1')
    expect(terminalView({ client: 'other', n: 3, t }).label).toBe('Other CLI · 3')
    expect(terminalView({ client: undefined, n: 2, t })).toEqual({
      label: 'Terminal 2',
      tooltip: 'Terminal 2'
    })
  })

  it('terminalGlyph reads only unmanagedClientOf', () => {
    const s = { sessionId: 'shellterm-x' } as Parameters<typeof terminalGlyph>[0]
    expect(terminalGlyph(s, { unmanagedClientOf: () => 'codex' })).toBe('unknown')
    expect(terminalGlyph(s, { unmanagedClientOf: () => undefined })).toBeNull()
  })
})

describe('the fleet report follows the agent and the setting', () => {
  it('re-sends the shell sessions with unmanagedClient when an agent is detected or the setting flips', async () => {
    const { id, screen, report } = await setup()
    const last = (): { sessionId: string; unmanagedClient?: string }[] =>
      report.mock.calls.at(-1)?.[0] ?? []
    await nextTick()
    expect(last().find((e) => e.sessionId === id)?.unmanagedClient).toBeUndefined()

    screen('working', 'codex')
    await nextTick()
    expect(last().find((e) => e.sessionId === id)?.unmanagedClient).toBeUndefined() // setting off

    setUnmanagedClientsEnabled(true)
    await nextTick()
    expect(last().find((e) => e.sessionId === id)?.unmanagedClient).toBe('codex')

    screen(null, null)
    await nextTick()
    expect(last().find((e) => e.sessionId === id)).toBeDefined()
    expect('unmanagedClient' in (last().find((e) => e.sessionId === id) ?? {})).toBe(false)
  })

  it('the setting persists under om2tab.unmanagedClients', () => {
    setUnmanagedClientsEnabled(true)
    expect(unmanagedClientsEnabled.value).toBe(true)
    expect(localStorage.getItem('om2tab.unmanagedClients')).toBe('true')
    setUnmanagedClientsEnabled(false)
    expect(localStorage.getItem('om2tab.unmanagedClients')).toBeNull()
  })
})
