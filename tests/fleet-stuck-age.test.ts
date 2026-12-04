import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import type { FolderEntry } from '../src/preload'
import { STUCK_AFTER_MS } from '../src/renderer/src/stores/fleet-state'

/**
 * A Fleet card for a stuck session says "No sign of life for {time}". The stuck verdict fires only
 * after STUCK_AFTER_MS of silence, so the time must count from the last sign of life, not from the
 * moment the verdict flipped (which would read "<1m" for a session silent for three minutes).
 */

const T0 = 1_760_000_000_000

let cb: Record<string, ((p: never) => void) | undefined>
function installWindow(disk: FolderEntry[]): void {
  cb = {}
  const on =
    (name: string) =>
    (fn: (p: never) => void): (() => void) => {
      cb[name] = fn
      return () => undefined
    }
  const known: Record<string, unknown> = {
    foldersLoad: async () =>
      disk.map((f) => ({ ...f, sessions: f.sessions.map((s) => ({ ...s })) })),
    userProjectsList: async () => ({ projects: [], hiddenPaths: [] }),
    orchestratorListArmed: async () => [],
    approvalsList: async () => [],
    fleetReportShellSessions: () => undefined
  }
  ;(globalThis as unknown as { window: unknown }).window = {
    api: new Proxy(known, {
      get: (t, k: string) => (k in t ? t[k] : k.startsWith('on') ? on(k) : async () => undefined),
      has: () => true
    }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  }
}

describe('the Fleet age of a stuck session', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    setActivePinia(createPinia())
  })
  afterEach(() => {
    vi.useRealTimers()
    delete (globalThis as unknown as { window?: unknown }).window
  })

  it('counts from the last sign of life when a watched session turns stuck', async () => {
    installWindow([
      {
        path: '/repos/a',
        alias: 'a',
        gitBranch: '',
        sessions: [
          {
            sessionId: 's-1',
            fullPath: '/x/a/s-1.jsonl',
            fileMtime: 1,
            firstPrompt: 'prompt',
            summary: 'session',
            messageCount: 3,
            created: new Date(T0 - 60 * 60_000).toISOString(),
            modified: new Date(T0 - 30_000).toISOString(),
            gitBranch: '',
            projectPath: '/repos/a',
            isSidechain: false,
            status: 'idle',
            transcriptState: 'idle',
            agents: [],
            resumable: true,
            bridged: false
          }
        ]
      }
    ] as unknown as FolderEntry[])
    const store = useSessionsStore()
    await store.init()

    // Working now: a hook event at T0 is its last sign of life.
    cb.onHook!({ sessionId: 's-1', taskState: 'working', ts: T0 } as never)
    await nextTick()
    expect(store.fleetEntries.find((e) => e.sessionId === 's-1')?.state).toBe('working')

    // Silent past the threshold: the verdict flips to stuck while Harnu watches.
    vi.setSystemTime(T0 + STUCK_AFTER_MS + 60_000)
    store.nowTick = Date.now()
    await nextTick()
    expect(store.fleetEntries.find((e) => e.sessionId === 's-1')?.state).toBe('stuck')
    expect(store.fleetStateSince('s-1')).toBe(T0)
  })
})
