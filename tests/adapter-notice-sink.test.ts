/**
 * T545 E6: where an adapter's notice goes. Before main has set the sink there is nowhere to show it,
 * and the answer must say so: the adapter records a version as noticed only for a shown notice.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { AdapterNotice } from '../src/shared/agent-adapter'

type Host = { notice?: (provider: string, n: AdapterNotice) => unknown }
const h = vi.hoisted(() => ({ host: null as Host | null }))

vi.mock('electron', () => ({
  app: { getPath: (): string => '/nowhere' },
  ipcMain: { handle: (): void => {} }
}))
vi.mock('../src/main/adapter-router', async (original) => ({
  ...(await original<typeof import('../src/main/adapter-router')>()),
  startAdapterRouter: async (_providers: unknown, _context: unknown, host: Host): Promise<void> => {
    h.host = host
  }
}))
vi.mock('../src/main/own-session-ledger', () => ({
  OWN_LEDGER_FILE: 'own.json',
  createOwnSessionLedger: () => ({ load: async () => {}, entries: () => [], ids: () => [] }),
  recordOwnSessions: (): void => {},
  bootOwnSessions: (deps: { startRouter: () => Promise<void> }) => deps.startRouter()
}))
vi.mock('../src/main/adapter-registry', async (original) => ({
  ...(await original<typeof import('../src/main/adapter-registry')>()),
  cleanupDisabledClients: async (): Promise<void> => {},
  knownProviders: (): string[] => []
}))
vi.mock('../src/main/experimental-clients', async (original) => ({
  ...(await original<typeof import('../src/main/experimental-clients')>()),
  loadExperimentalClients: async (): Promise<void> => {}
}))
vi.mock('../src/main/settings', () => ({ readExperimentalClientsSetting: async () => [] }))
vi.mock('../src/main/adapter-sessions', () => ({
  refreshAdapterSessions: async (): Promise<void> => {},
  startAdapterSessionSource: (): void => {}
}))
vi.mock('../src/main/fleet-model', () => ({ applyProviderSessions: (): void => {} }))
vi.mock('../src/main/message-delivery', () => ({ messagePromptPort: {} }))

const notice: AdapterNotice = {
  folderPath: '/work/example',
  title: 't',
  description: 'd',
  kind: 'warning'
}

describe('the adapter notice sink (T545 E6)', () => {
  let setSink: (fn: ((n: AdapterNotice) => unknown) | null) => void

  beforeAll(async () => {
    const shell = await import('../src/main/adapter-router-ipc')
    setSink = shell.setAdapterNoticeSink
    shell.registerAdapterRouter(() => null)
    await vi.waitFor(() => expect(h.host).not.toBeNull())
  })

  it('answers that nothing was shown while no sink is set', () => {
    setSink(null)
    expect(h.host!.notice!('antigravity', notice)).toEqual({ ok: false, error: 'NO_SINK' })
  })

  it('hands the notice to the sink and returns its answer', () => {
    const seen: AdapterNotice[] = []
    const answer = Promise.resolve({ ok: true })
    setSink((n) => {
      seen.push(n)
      return answer
    })
    expect(h.host!.notice!('antigravity', notice)).toBe(answer)
    expect(seen).toEqual([notice])
  })
})
